package handlers_test

import (
	"encoding/json"
	"fmt"
	"net/url"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/changelog"
)

// listed reads GET /change-log and returns the labels of the rows, in order, and the total.
func (g *clGate) listed(tok, query string) (labels []string, total int, rows []api.ChangeLogEntry) {
	g.t.Helper()
	w := g.call("GET", "/change-log?"+query, "", tok)
	var out api.ChangeLogListResponse
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != 200 || out.Meta == nil {
		g.t.Fatalf("GET /change-log?%s: %d %s", query, w.Code, w.Body)
	}
	labels = []string{}
	for _, r := range out.Data {
		labels = append(labels, r.EntityLabel)
	}
	return labels, out.Meta.Total, out.Data
}

// listFilters: newest first, each filter narrows, the days are Jakarta days, and a row past the
// retention is not returned even before it is removed.
func (g *clGate) listFilters(t *testing.T) {
	g.t = t
	_, tok, _ := g.admin("cl-list@example.test", "CL Daftar")
	// A recent Jakarta day, so the rows stay inside the retention, with a row on each side of both of
	// its midnights.
	wib := time.FixedZone("WIB", 7*3600)
	y, m, d := time.Now().In(wib).AddDate(0, 0, -40).Date()
	start := time.Date(y, m, d, 0, 0, 0, 0, wib)
	next := start.AddDate(0, 0, 1)
	day := func(t time.Time) string { return t.Format("2006-01-02") }
	g.exec(`INSERT INTO change_log(occurred_at,source,actor_name,entity_type,action,entity_label,change_count,changes) VALUES
		($1,'user','Zed Lama','cl_list','updated','ZZ malam',0,'[]'),
		($2,'user','Zed Lama','cl_list','updated','ZZ 100% pagi',1,
		 '[{"field":"price","key":"30ml","old":["1000"],"new":null}]'),
		($3,'erp','Zed 100','cl_list','pulled','ZZ 1000',0,'[]'),
		($4,'user','Zed Lain','cl_other','updated','ZZ besok',0,'[]'),
		(now() - interval '25 months','system','','cl_old','updated','ZZ 25 bulan',0,'[]'),
		(now() - interval '23 months','system','','cl_old','updated','ZZ 23 bulan',0,'[]')`,
		start.Add(-time.Second), start, next.Add(-time.Second), next)

	check := func(query string, total int, want ...string) {
		t.Helper()
		got, n, _ := g.listed(tok, query)
		if want == nil {
			want = []string{}
		}
		if n != total || !slices.Equal(got, want) {
			t.Errorf("%s = %q of %d, want %q of %d", query, got, n, want, total)
		}
	}
	check("type=cl_list", 3, "ZZ 1000", "ZZ 100% pagi", "ZZ malam")
	check("type=cl_list&limit=2&page=2", 3, "ZZ malam")
	check("type=cl_list&page=9", 3)
	check("type=cl_list&from="+day(start)+"&to="+day(start), 2, "ZZ 1000", "ZZ 100% pagi")
	check("type=cl_list&to="+day(start.AddDate(0, 0, -1)), 1, "ZZ malam")
	check("from="+day(next)+"&to="+day(next), 1, "ZZ besok")
	// A search reads the record's name and the person's; % is a character like any other.
	check("q="+url.QueryEscape("100%"), 1, "ZZ 100% pagi")
	check("q="+url.QueryEscape("zed 100"), 1, "ZZ 1000")
	check("q=besok&type=cl_list", 0)
	check("type=cl_old", 1, "ZZ 23 bulan")

	// Rows of the same moment keep one order, so a page neither repeats nor skips one. The ids are
	// inserted out of order.
	g.exec(`INSERT INTO change_log(id,occurred_at,source,entity_type,action,entity_label)
		SELECT ('00000000-0000-4000-8c00-0000000000f' || n)::uuid, $1, 'system', 'cl_tie', 'updated', 'ZZ kembar ' || n
		  FROM unnest(ARRAY[2,3,1]) AS n`, start)
	for i, label := range []string{"ZZ kembar 3", "ZZ kembar 2", "ZZ kembar 1"} {
		check(fmt.Sprintf("type=cl_tie&limit=1&page=%d", i+1), 3, label)
	}

	const actor = "00000000-0000-4000-8c00-0000000000e1"
	g.exec(`UPDATE change_log SET actor_id=$1 WHERE entity_label='ZZ 1000'`, actor)
	_, _, named := g.listed(tok, "type=cl_list&q=1000")
	if id, err := named[0].ActorId.Get(); err != nil || id.String() != actor {
		t.Errorf("actor id: %v %v, want %s", id, err, actor)
	}

	_, _, rows := g.listed(tok, "type=cl_list&q=pagi")
	raw, err := json.Marshal(rows[0])
	if err != nil {
		t.Fatal(err)
	}
	for _, part := range []string{`"source":"user"`, `"actorName":"Zed Lama"`, `"actorId":null`, `"entityId":null`,
		`"changeCount":1`, `"field":"price"`, `"key":"30ml"`, `"old":["1000"]`, `"new":null`} {
		if !strings.Contains(string(raw), part) {
			t.Errorf("row lacks %s: %s", part, raw)
		}
	}

	for query, message := range map[string]string{
		"type=" + strings.Repeat("a", 41): "Filter tidak valid.",
		"q=" + strings.Repeat("a", 101):   "Filter tidak valid.",
		"from=kemarin":                    "Tanggal tidak valid.",
	} {
		if w := g.call("GET", "/change-log?"+query, "", tok); w.Code != 400 || !strings.Contains(w.Body.String(), message) {
			t.Errorf("%.20s: %d %s, want 400 %q", query, w.Code, w.Body, message)
		}
	}
}

// startCleanUps: the two clean-ups of a server start may run from several instances at once.
func (g *clGate) startCleanUps(t *testing.T) {
	g.t = t
	g.exec(`INSERT INTO customers(id,name,phone,deleted_at)
		VALUES ('00000000-0000-4000-8c00-0000000000d1','CL Hapus','',now())`)
	g.exec(`INSERT INTO change_log(occurred_at,source,entity_type,action,entity_id,entity_label,change_count,changes)
		SELECT now(),'user','discount_code','updated','00000000-0000-4000-8c00-0000000000d2'::uuid,'CLBERSAMA',1,
		  '[{"field":"customerId","old":null,"new":["00000000-0000-4000-8c00-0000000000d1"]}]'::jsonb
		  FROM generate_series(1,200)
		UNION ALL
		SELECT now() - interval '25 months','system','user','updated',NULL::uuid,'CL basi',0,'[]'::jsonb
		  FROM generate_series(1,200)`)
	const instances = 4
	errs := make(chan error, 2*instances)
	for range instances {
		go func() {
			_, err := changelog.Purge(g.ctx, g.pool, 5000)
			errs <- err
			_, err = changelog.ForgetDeletedCustomers(g.ctx, g.pool)
			errs <- err
		}()
	}
	for range 2 * instances {
		if err := <-errs; err != nil {
			t.Error(err)
		}
	}
	if left := g.one(`SELECT count(*)::text FROM change_log WHERE entity_label IN ('CLBERSAMA','CL basi')`); left != "0" {
		t.Errorf("%s rows left to clean", left)
	}
}
