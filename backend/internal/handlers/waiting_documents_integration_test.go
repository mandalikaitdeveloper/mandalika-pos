package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/integration/erp"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/service"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// What head office sees as waiting (opt-in fresh synthetic cluster, port 26513, prefix WD):
// transfer numbers, the ERP outbox state and what a tablet says about data it has not sent.
const (
	wdOutlet = "00000000-0000-4000-8a3d-00000000000a"
	wdOther  = "00000000-0000-4000-8a3d-00000000000b"
	wdClosed = "00000000-0000-4000-8a3d-00000000000c"
)

func TestWaitingDocumentsPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "WD", 26513)
	wdExec(t, ctx, pool, `INSERT INTO outlets (id, name, code) VALUES ($1,'WD Satu','WD-1'), ($2,'WD Dua','WD-2')`, wdOutlet, wdOther)

	wdTransferNumbers(t, ctx, pool)
	wdErpState(t, ctx, pool)
	wdTablets(t, ctx, pool)
}

func wdExec(t *testing.T, ctx context.Context, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(ctx, sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func wdTransferNumbers(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	kinds := []struct{ table, sequence, prefix string }{
		{"transfers", "transfer_no_seq", "TRF-"},
		{"ingredient_transfers", "ingredient_transfer_no_seq", "ITRF-"},
	}
	next := func(t *testing.T, table string) (no string) {
		t.Helper()
		if err := pool.QueryRow(ctx, `INSERT INTO `+table+` (source_outlet_id, dest_outlet_id)
			VALUES ($1,$2) RETURNING transfer_no`, wdOutlet, wdOther).Scan(&no); err != nil {
			t.Fatal(err)
		}
		return no
	}
	t.Run("transfer_numbers_grow", func(t *testing.T) {
		for _, k := range kinds {
			wdExec(t, ctx, pool, `SELECT setval($1::regclass, 99998)`, k.sequence)
			for _, want := range []string{"99999", "100000", "100001"} {
				if got := next(t, k.table); got != k.prefix+want {
					t.Errorf("%s: number = %q, want %q", k.table, got, k.prefix+want)
				}
			}
		}
	})
	t.Run("transfer_numbers_short", func(t *testing.T) {
		for _, k := range kinds {
			wdExec(t, ctx, pool, `SELECT setval($1::regclass, 6)`, k.sequence)
			if got := next(t, k.table); got != k.prefix+"00007" {
				t.Errorf("%s: number = %q, want %q", k.table, got, k.prefix+"00007")
			}
		}
	})
	t.Run("transfer_numbers_one_step", func(t *testing.T) {
		for _, k := range kinds {
			wdExec(t, ctx, pool, `SELECT setval($1::regclass, 200)`, k.sequence)
			next(t, k.table)
			var last int
			if err := pool.QueryRow(ctx, `SELECT last_value FROM `+k.sequence).Scan(&last); err != nil {
				t.Fatal(err)
			}
			if last != 201 {
				t.Errorf("%s: counter = %d after one insert, want 201", k.table, last)
			}
		}
	})
}

type wdWaiting struct {
	OldestAt   *time.Time `json:"oldestAt"`
	Overdue    bool       `json:"overdue"`
	KeyRefused bool       `json:"keyRefused"`
	LateCount  *int       `json:"lateCount"`
	Relay      string     `json:"relay"`
}

var (
	wdRelayOff     = config.ERPRelay{}
	wdRelayOn      = config.ERPRelay{Enabled: true, BaseURL: "https://erp.invalid", APIKey: "wd-key", Brand: "mandalika"}
	wdRelayInvalid = config.ERPRelay{Enabled: true}
)

// wdOutbox reads the ERP state the way the Backoffice gets it.
func wdOutbox(t *testing.T, ctx context.Context, pool *pgxpool.Pool, cfg config.ERPRelay) wdWaiting {
	t.Helper()
	w := httptest.NewRecorder()
	NewErpOutbox(pool, cfg, false).ListOutbox(w, httptest.NewRequest(http.MethodGet, "/admin/erp/outbox?status=dead&limit=1", nil).WithContext(ctx))
	var out struct {
		Waiting *wdWaiting `json:"waiting"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &out); err != nil || w.Code != http.StatusOK || out.Waiting == nil || out.Waiting.LateCount == nil {
		t.Fatalf("outbox list = %d %s (err %v), want a waiting state", w.Code, w.Body.String(), err)
	}
	return *out.Waiting
}

// wdDocument inserts an outbox row in one state, created that long ago.
func wdDocument(t *testing.T, ctx context.Context, pool *pgxpool.Pool, status string, age time.Duration) {
	t.Helper()
	wdExec(t, ctx, pool, `INSERT INTO erp_outbox (document_id, doc_key, kind, location_type, location_id, ref_type, ref_id, status, created_at)
		VALUES (gen_random_uuid(), 'wd:' || gen_random_uuid(), 'sale', 'outlet', $1, 'order', gen_random_uuid(), $2,
		        now() - make_interval(secs => $3))`, wdOutlet, status, age.Seconds())
}

func wdErpState(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	clear := func(t *testing.T) { t.Helper(); wdExec(t, ctx, pool, `DELETE FROM erp_outbox`) }
	want := func(t *testing.T, got wdWaiting, overdue, refused bool, late int) {
		t.Helper()
		if got.Overdue != overdue || got.KeyRefused != refused || *got.LateCount != late {
			t.Errorf("waiting = overdue %v keyRefused %v late %d, want %v %v %d",
				got.Overdue, got.KeyRefused, *got.LateCount, overdue, refused, late)
		}
	}

	t.Run("erp_empty", func(t *testing.T) {
		clear(t)
		got := wdOutbox(t, ctx, pool, wdRelayOn)
		want(t, got, false, false, 0)
		if got.OldestAt != nil {
			t.Errorf("oldestAt = %v with nothing waiting, want null", got.OldestAt)
		}
	})

	t.Run("erp_age", func(t *testing.T) {
		for _, c := range []struct {
			status  string
			age     time.Duration
			overdue bool
			late    int
		}{
			{"pending", 59 * time.Minute, false, 0},
			{"pending", 61 * time.Minute, true, 1},
			{"sending", 61 * time.Minute, true, 1},
			{"held", 61 * time.Minute, true, 0},
			{"dead", 61 * time.Minute, false, 0},
		} {
			clear(t)
			wdDocument(t, ctx, pool, c.status, c.age)
			got := wdOutbox(t, ctx, pool, wdRelayOn)
			want(t, got, c.overdue, false, c.late)
			if waits := c.status != "dead"; (got.OldestAt != nil) != waits {
				t.Errorf("%s: oldestAt = %v", c.status, got.OldestAt)
			} else if waits && time.Since(*got.OldestAt) < c.age-time.Minute {
				t.Errorf("%s: oldestAt = %v, want about %v ago", c.status, got.OldestAt, c.age)
			}
		}
		// An old held document does not make a fresh one late.
		clear(t)
		wdDocument(t, ctx, pool, "held", 48*time.Hour)
		wdDocument(t, ctx, pool, "pending", time.Minute)
		want(t, wdOutbox(t, ctx, pool, wdRelayOn), true, false, 0)
	})

	t.Run("erp_resend_has_no_age", func(t *testing.T) {
		clear(t)
		wdDocument(t, ctx, pool, "delivered", 90*24*time.Hour)
		var id string
		if err := pool.QueryRow(ctx, `UPDATE erp_outbox SET delivered_at = created_at RETURNING id::text`).Scan(&id); err != nil {
			t.Fatal(err)
		}
		if it, err := erp.Retry(ctx, pool, id); err != nil || it.Status != "pending" {
			t.Fatalf("retry = %v err %v, want pending", it.Status, err)
		}
		got := wdOutbox(t, ctx, pool, wdRelayOn)
		want(t, got, false, false, 0)
		if got.OldestAt != nil {
			t.Errorf("oldestAt = %v for a document that is only sent again, want null", got.OldestAt)
		}
	})

	// refuse runs the relay once against an ERP that answers one new document with the status.
	refuse := func(t *testing.T, status int) obrDoc {
		t.Helper()
		clear(t)
		obrPrepare(t, ctx, pool)
		d := obrSeed(t, ctx, pool, true, true)
		p := &obrPoster{reply: obrAnswer(status, `{"success":false,"error":"refused"}`)}
		obrRun(t, ctx, obrRelay(pool, p, erp.Config{}))
		r := obrGet(t, ctx, pool, d.docID)
		obrWant(t, r, "pending", 0)
		return d
	}

	t.Run("erp_key_refused", func(t *testing.T) {
		for _, status := range []int{http.StatusUnauthorized, http.StatusForbidden} {
			refuse(t, status)
			want(t, wdOutbox(t, ctx, pool, wdRelayOn), false, true, 0)
		}
	})

	t.Run("erp_key_refused_survives_claim", func(t *testing.T) {
		d := refuse(t, http.StatusUnauthorized)
		// Due again and claimed: the claim changes the status and updated_at, never the next attempt.
		wdExec(t, ctx, pool, `UPDATE erp_outbox SET next_attempt_at = now() - interval '1 minute',
			status = 'sending', updated_at = now() - interval '1 hour' WHERE document_id = $1`, d.docID)
		want(t, wdOutbox(t, ctx, pool, wdRelayOn), false, true, 0)
		wdExec(t, ctx, pool, `UPDATE erp_outbox SET status = 'pending', updated_at = now() WHERE document_id = $1`, d.docID)
		want(t, wdOutbox(t, ctx, pool, wdRelayOn), false, true, 0)
	})

	t.Run("erp_key_fixed", func(t *testing.T) {
		d := refuse(t, http.StatusUnauthorized)
		obrDue(t, ctx, pool, d.docID)
		obrRun(t, ctx, obrRelay(pool, &obrPoster{reply: obrOK("applied")}, erp.Config{}))
		obrWant(t, obrGet(t, ctx, pool, d.docID), "delivered", 1)
		want(t, wdOutbox(t, ctx, pool, wdRelayOn), false, false, 0)

		// A refusal that no run renews any more no longer counts.
		clear(t)
		wdDocument(t, ctx, pool, "pending", time.Minute)
		wdExec(t, ctx, pool, `UPDATE erp_outbox SET last_http_status = 401, next_attempt_at = now() - interval '6 minutes'`)
		want(t, wdOutbox(t, ctx, pool, wdRelayOn), false, false, 0)
	})

	t.Run("erp_held_is_not_a_refused_key", func(t *testing.T) {
		clear(t)
		wdDocument(t, ctx, pool, "held", time.Minute)
		wdExec(t, ctx, pool, `UPDATE erp_outbox SET last_http_status = 401, next_attempt_at = now() + interval '5 minutes'`)
		want(t, wdOutbox(t, ctx, pool, wdRelayOn), false, false, 0)
	})

	t.Run("erp_relay_states", func(t *testing.T) {
		clear(t)
		for state, cfg := range map[string]config.ERPRelay{"on": wdRelayOn, "off": wdRelayOff, "invalid": wdRelayInvalid} {
			if got := wdOutbox(t, ctx, pool, cfg).Relay; got != state {
				t.Errorf("relay = %q, want %q", got, state)
			}
		}
	})
}

func wdTablets(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	const user = "00000000-0000-4000-8a3d-0000000000e1"
	dev := func(n int) string { return fmt.Sprintf("00000000-0000-4000-8a3d-%012d", n) }
	wdExec(t, ctx, pool, `INSERT INTO users(id,email,password_hash,display_name,role,outlet_id)
		VALUES($1,'wd@example.test','x','WD','manager',$2)`, user, wdOutlet)

	rd, wr := read.New(pool), write.New(pool)
	eng := syncpkg.New(pool, rd, service.NewOrderService(pool), wr)
	secret := []byte("WD-INTEGRATION-SYNTHETIC-KEY-0123456789")
	eng.ContactKey = syncpkg.DeriveContactKey(secret)
	token := func(role string) string {
		tok, err := auth.IssueAccess(secret, time.Hour, user, role, wdOutlet, []string{"create_order", "manage_settings"})
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	// app serves like one server instance: its write throttle lives as long as it does.
	app := func() func(method, path, role string) (int, []byte) {
		h := New(rd, nil, auth.NewStore(pool), wr, nil, eng, nil)
		router := chi.NewRouter()
		authWrap := mw.RequireAuth(&config.Config{AccessSecret: secret})
		router.With(authWrap).Get("/sync/version", h.SyncVersion)
		router.With(authWrap).Get("/pos/devices", h.ListPOSDevices)
		return func(method, path, role string) (int, []byte) {
			r := httptest.NewRequest(method, path, nil).WithContext(ctx)
			r.Header.Set("Authorization", "Bearer "+token(role))
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r)
			return w.Code, w.Body.Bytes()
		}
	}
	poll := func(t *testing.T, call func(string, string, string) (int, []byte), device, query string) {
		t.Helper()
		if code, body := call(http.MethodGet, "/sync/version?deviceId="+device+query, "cashier"); code != http.StatusOK {
			t.Fatalf("poll %s = %d %s", query, code, body)
		}
	}
	type row struct {
		count          *int
		age            *float64 // seconds between the oldest item and the report
		reported, seen bool
	}
	read1 := func(t *testing.T, device string) (r row) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT queue_count, extract(epoch FROM queue_seen_at - queue_oldest_at)::float8,
			queue_seen_at IS NOT NULL, last_seen_at IS NOT NULL FROM pos_devices WHERE device_id=$1`, device).
			Scan(&r.count, &r.age, &r.reported, &r.seen); err != nil {
			t.Fatal(err)
		}
		return r
	}
	register := func(t *testing.T, n int, outlet string) string {
		t.Helper()
		wdExec(t, ctx, pool, `INSERT INTO pos_devices(device_id,outlet_id,code) VALUES($1,$2,$3)`, dev(n), outlet, fmt.Sprintf("W%d", n))
		return dev(n)
	}
	// held gives the device a saved report of 2 items, the oldest 90 minutes old.
	held := func(t *testing.T, n int) string {
		t.Helper()
		d := register(t, n, wdOutlet)
		poll(t, app(), d, "&appVersion=2.30.0&nativeVersionCode=14&queueCount=2&queueAgeSec=5400")
		if r := read1(t, d); r.count == nil || *r.count != 2 {
			t.Fatalf("row = %+v, want a saved report of 2", r)
		}
		return d
	}

	t.Run("tablet_queue_saved", func(t *testing.T) {
		d, call := register(t, 1, wdOutlet), app()
		poll(t, call, d, "&queueCount=3&queueAgeSec=120")
		if r := read1(t, d); r.count == nil || *r.count != 3 || r.age == nil || *r.age != 120 || !r.reported {
			t.Fatalf("row = %+v, want 3 items, the oldest 120 s", r)
		}
		poll(t, call, d, "&queueCount=0") // the same instance, within seconds: a change is written at once
		if r := read1(t, d); r.count == nil || *r.count != 0 || r.age != nil || !r.reported {
			t.Fatalf("row = %+v, want an empty queue", r)
		}
	})

	t.Run("tablet_old_bundle", func(t *testing.T) {
		d := held(t, 2)
		poll(t, app(), d, "")
		if r := read1(t, d); r.count == nil || *r.count != 2 || r.age == nil || !r.reported {
			t.Fatalf("row = %+v, want the report unchanged", r)
		}
	})

	t.Run("tablet_bad_values", func(t *testing.T) {
		d := held(t, 3)
		for _, q := range []string{"&queueCount=abc", "&queueCount=-1", "&queueCount=5&queueAgeSec=x", "&queueCount=999999999999"} {
			poll(t, app(), d, q)
			if r := read1(t, d); r.count == nil || *r.count != 2 || r.age == nil || *r.age != 5400 {
				t.Fatalf("%s: row = %+v, want the report unchanged", q, r)
			}
		}
	})

	t.Run("tablet_queue_unknown", func(t *testing.T) {
		d := held(t, 4)
		poll(t, app(), d, "&queueCount=unknown")
		if r := read1(t, d); r.count != nil || r.age != nil || r.reported || !r.seen {
			t.Fatalf("row = %+v, want not known", r)
		}
	})

	type listed struct {
		Code             string  `json:"code"`
		Attention        *string `json:"attention"`
		AttentionCounted bool    `json:"attentionCounted"`
		QueueCount       *int    `json:"queueCount"`
	}
	list := func(t *testing.T, role string) map[string]listed {
		t.Helper()
		code, body := app()(http.MethodGet, "/pos/devices", role)
		var out struct {
			Data struct {
				Devices []listed `json:"devices"`
			} `json:"data"`
		}
		if err := json.Unmarshal(body, &out); err != nil || code != http.StatusOK {
			t.Fatalf("list = %d %s", code, body)
		}
		m := map[string]listed{}
		for _, d := range out.Data.Devices {
			if _, twice := m[d.Code]; twice {
				t.Errorf("tablet %s is listed twice", d.Code)
			}
			m[d.Code] = d
		}
		return m
	}
	// silent leaves a tablet that last reported 4 hours ago at an outlet whose shift is open.
	silent := func(t *testing.T, n int, outlet string) {
		t.Helper()
		register(t, n, outlet)
		wdExec(t, ctx, pool, `UPDATE pos_devices SET last_seen_at = now() - interval '4 hours',
			version_seen_at = now() - interval '4 hours' WHERE device_id=$1`, dev(n))
		wdExec(t, ctx, pool, `INSERT INTO shifts (outlet_id, cashier_id, cashier_name, status, opened_at)
			VALUES ($1,$2,'WD','open', now() - interval '8 hours') ON CONFLICT DO NOTHING`, outlet, user)
	}

	t.Run("tablet_silent_scope", func(t *testing.T) {
		silent(t, 5, wdOutlet)
		silent(t, 6, wdOther)
		// Closed shifts neither repeat a tablet in the list nor mark one as silent.
		wdExec(t, ctx, pool, `INSERT INTO outlets (id, name, code) VALUES ($1,'WD Tiga','WD-3')`, wdClosed)
		register(t, 9, wdClosed)
		wdExec(t, ctx, pool, `UPDATE pos_devices SET last_seen_at = now() - interval '4 hours',
			version_seen_at = now() - interval '4 hours' WHERE device_id=$1`, dev(9))
		for _, outlet := range []string{wdOutlet, wdOutlet, wdClosed} {
			wdExec(t, ctx, pool, `INSERT INTO shifts (outlet_id, cashier_id, cashier_name, status, opened_at, closed_at)
				VALUES ($1,$2,'WD','closed', now() - interval '8 hours', now() - interval '1 hour')`, outlet, user)
		}
		if d := list(t, "admin")["W9"]; d.Code != "W9" || d.Attention != nil {
			t.Errorf("quiet tablet with only a closed shift = %+v", d)
		}
		own := list(t, "manager")
		if d := own["W5"]; d.Attention == nil || *d.Attention != "silent" || !d.AttentionCounted {
			t.Errorf("own silent tablet = %+v", d)
		}
		if _, ok := own["W6"]; ok {
			t.Error("a manager of one outlet sees the other outlet's tablet")
		}
		if d := own["W3"]; d.Attention == nil || *d.Attention != "queue" || d.QueueCount == nil || *d.QueueCount != 2 {
			t.Errorf("tablet with old data = %+v", d)
		}
		if d := list(t, "admin")["W6"]; d.Attention == nil || *d.Attention != "silent" {
			t.Errorf("admin, other outlet = %+v", d)
		}
		wdExec(t, ctx, pool, `UPDATE outlets SET is_active = false WHERE id = $1`, wdOther)
		defer wdExec(t, ctx, pool, `UPDATE outlets SET is_active = true WHERE id = $1`, wdOther)
		if d := list(t, "admin")["W6"]; d.Attention == nil || d.AttentionCounted {
			t.Errorf("silent tablet of an inactive outlet = %+v, want marked but not counted", d)
		}
	})

	t.Run("tablet_smoke_row", func(t *testing.T) {
		// A device that only registered and polled without a version is never flagged, shift open or not.
		d := register(t, 7, wdOutlet)
		poll(t, app(), d, "")
		wdExec(t, ctx, pool, `UPDATE pos_devices SET last_seen_at = now() - interval '4 hours' WHERE device_id=$1`, d)
		if got := list(t, "manager")["W7"]; got.Code != "W7" || got.Attention != nil {
			t.Errorf("tablet that never reported = %+v", got)
		}
	})

	t.Run("tablet_count_check", func(t *testing.T) {
		// W8 was in touch after its report and sent none: the saved number is not shown any more.
		held(t, 8)
		wdExec(t, ctx, pool, `UPDATE pos_devices SET queue_seen_at = last_seen_at - interval '16 minutes',
			queue_oldest_at = queue_oldest_at - interval '16 minutes' WHERE device_id=$1`, dev(8))
		out, err := rd.CountReadiness(ctx, wdOutlet, time.Now())
		if err != nil {
			t.Fatal(err)
		}
		raw, err := json.Marshal(out.Tablets)
		if err != nil {
			t.Fatal(err)
		}
		var tablets []listed
		if err := json.Unmarshal(raw, &tablets); err != nil {
			t.Fatal(err)
		}
		counts := map[string]*int{}
		for _, d := range tablets {
			counts[d.Code] = d.QueueCount
		}
		if c := counts["W3"]; c == nil || *c != 2 {
			t.Errorf("W3 queueCount = %v, want 2", c)
		}
		if c := counts["W1"]; c == nil || *c != 0 {
			t.Errorf("W1 queueCount = %v, want 0", c)
		}
		if c, ok := counts["W4"]; !ok || c != nil {
			t.Errorf("W4 queueCount = %v (listed %v), want not known", c, ok)
		}
		if c, ok := counts["W8"]; !ok || c != nil {
			t.Errorf("W8 queueCount = %v (listed %v), want not known", c, ok)
		}
	})
}
