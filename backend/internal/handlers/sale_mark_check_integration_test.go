package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alicebob/miniredis/v2"
	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/cache"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/coverage"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/write"
)

// lastSQL keeps the last statement the server ran that reads the open or the checked marks, so that the plan
// can be asked for exactly what the routes send.
type lastSQL struct {
	mu   sync.Mutex
	sql  string
	args []any
}

func (l *lastSQL) keep(sql string, args []any) {
	if !strings.Contains(sql, "o.marks_checked_at IS ") || !strings.Contains(sql, "count(*)") {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.sql, l.args = sql, args
}

func (l *lastSQL) TraceQueryStart(ctx context.Context, _ *pgx.Conn, d pgx.TraceQueryStartData) context.Context {
	l.keep(d.SQL, d.Args)
	return ctx
}
func (l *lastSQL) TraceQueryEnd(context.Context, *pgx.Conn, pgx.TraceQueryEndData) {}
func (l *lastSQL) TraceBatchStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceBatchStartData) context.Context {
	return ctx
}
func (l *lastSQL) TraceBatchQuery(_ context.Context, _ *pgx.Conn, d pgx.TraceBatchQueryData) {
	l.keep(d.SQL, d.Args)
}
func (l *lastSQL) TraceBatchEnd(context.Context, *pgx.Conn, pgx.TraceBatchEndData) {}

// A sale with a price or gift mark is checked once, with a reason, by somebody who neither sold nor corrected
// it; the list and the number of open ones follow. Everything goes through the server's own router
// (opt-in fresh synthetic cluster, port 26523, prefix MC).
func TestSaleMarkCheckPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "MC", 26523)
	const (
		outlet  = "00000000-0000-4000-9f00-000000000001"
		second  = "00000000-0000-4000-9f00-000000000002"
		cashier = "00000000-0000-4000-9f00-000000000011"
		adminA  = "00000000-0000-4000-9f00-000000000012"
		adminB  = "00000000-0000-4000-9f00-000000000013"
		spvA    = "00000000-0000-4000-9f00-000000000014"
		spvB    = "00000000-0000-4000-9f00-000000000015"
		spvC    = "00000000-0000-4000-9f00-000000000016"
		plain   = "00000000-0000-4000-9f00-000000000017" // a manager without the right
		wide    = "00000000-0000-4000-9f00-000000000018" // a manager of both outlets
		away    = "00000000-0000-4000-9f00-000000000019" // a supervisor of the second outlet only
		all     = "00000000-0000-4000-9f00-00000000001a" // a manager set to "Semua Outlet"
		product = "00000000-0000-4000-9f00-000000000021"
		size    = "110ml"
		device  = "00000000-0000-4000-9f00-0000000000d1"
	)
	const (
		msgInvolved  = "Tanda ini harus dicek orang lain, bukan kasir transaksi ini atau orang yang memperbaikinya."
		msgCancelled = "Transaksi ini sudah dibatalkan, jadi tandanya tidak perlu dicek."
		msgUnmarked  = "Transaksi ini tidak punya tanda harga atau hadiah."
	)
	msgChecked := func(name string) string {
		return "Tanda ini sudah dicek oleh " + name + ". Muat ulang transaksi untuk melihat alasannya."
	}
	// cur is the running subtest, which the helpers below report to.
	cur := t
	run := func(name string, fn func(t *testing.T)) {
		t.Run(name, func(t *testing.T) {
			cur = t
			fn(t)
		})
	}
	exec := func(q string, args ...any) {
		cur.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			cur.Fatalf("%v: %s", err, q)
		}
	}
	str := func(q string, args ...any) string {
		cur.Helper()
		var s *string
		if err := pool.QueryRow(ctx, q, args...).Scan(&s); err != nil {
			cur.Fatalf("%s: %v", q, err)
		}
		if s == nil {
			return "<null>"
		}
		return *s
	}
	exec(`INSERT INTO outlets(id,name) VALUES($1,'MC satu'),($2,'MC dua')`, outlet, second)
	for _, u := range []struct{ id, name, role, outlet string }{
		{cashier, "MC Kasir", "cashier", outlet}, {adminA, "MC Admin A", "admin", ""}, {adminB, "MC Admin B", "admin", ""},
		{spvA, "MC SPV A", "manager", outlet}, {spvB, "MC SPV B", "manager", outlet}, {spvC, "MC SPV C", "manager", outlet},
		{plain, "MC Manajer", "manager", outlet}, {wide, "MC Manajer Dua", "manager", outlet}, {away, "MC SPV Dua", "manager", second},
	} {
		exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id)
		      VALUES($1,$2||'@example.invalid','x',$3,$4,NULLIF($5,'')::uuid)`, u.id, u.id, u.name, u.role, u.outlet)
	}
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,all_outlets)
	      VALUES($1,'mc-all@example.invalid','x','MC Semua','manager',true)`, all)
	exec(`INSERT INTO products(id,name) VALUES($1,'MC parfum')`, product)
	exec(`INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,$2,100000,0,'MCSKU1')`, product, size)
	exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock)
	      SELECT id,$1,$2,100000 FROM outlets WHERE id IN ($3,$4)`, product, size, outlet, second)

	trace := &lastSQL{}
	traced := pool.Config()
	traced.ConnConfig.Tracer = trace
	tracedPool, err := pgxpool.NewWithConfig(ctx, traced)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(tracedPool.Close)
	secret := []byte("MC-INTEGRATION-SYNTHETIC-KEY-0123456789")
	srv := FullRouter(&config.Config{AccessSecret: secret, RefreshSecret: []byte("MC-SYNTHETIC-REFRESH-KEY"),
		AccessTTL: time.Hour, RefreshTTL: time.Hour, RateLimitRPS: 100000, TrustedProxyHops: 1}, tracedPool)

	token := func(uid, role, outletID string, cov coverage.Coverage, perms ...string) string {
		cur.Helper()
		tk, err := auth.IssueAccessCov(secret, time.Hour, uid, role, outletID, perms, 0, cov)
		if err != nil {
			cur.Fatal(err)
		}
		return tk
	}
	none := coverage.Coverage{}
	tokens := map[string]string{
		cashier: token(cashier, "cashier", outlet, none, "create_order", "void_own_shift", "process_refund"),
		adminA:  token(adminA, "admin", "", none),
		adminB:  token(adminB, "admin", "", none),
		spvA:    token(spvA, "manager", outlet, none, "create_order", "void_any", "process_refund"),
		spvB:    token(spvB, "manager", outlet, none, "create_order", "void_any"),
		spvC:    token(spvC, "manager", outlet, none, "create_order", "void_any"),
		plain:   token(plain, "manager", outlet, none, "view_reports", "void_own_shift"),
		wide:    token(wide, "manager", outlet, coverage.Coverage{OutletIDs: []string{outlet, second}}, "void_any"),
		away:    token(away, "manager", second, none, "create_order", "void_any"),
		all:     token(all, "manager", "", coverage.Coverage{All: true}, "void_any"),
	}
	cashierWithRight := token(cashier, "cashier", outlet, none, "create_order", "void_any")

	// do sends one request; at is the X-Outlet-Id header, "" for none. Safe to call from any goroutine.
	var keys atomic.Int64
	do := func(tk, method, path, at string, body any) (int, map[string]any, string) {
		var raw []byte
		if body != nil {
			raw, _ = json.Marshal(body)
		}
		r := httptest.NewRequest(method, "/api/v1"+path, bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tk)
		r.Header.Set("Content-Type", "application/json")
		r.Header.Set("Idempotency-Key", fmt.Sprintf("mc-%d", keys.Add(1)))
		if at != "" {
			r.Header.Set("X-Outlet-Id", at)
		}
		w := httptest.NewRecorder()
		srv.ServeHTTP(w, r)
		out := map[string]any{}
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out, w.Body.String()
	}
	var seq atomic.Int64
	newID := func() string { return fmt.Sprintf("00000000-0000-4000-9f00-a%011d", seq.Add(1)) }

	shifts := map[string]string{outlet: newID(), second: newID()}
	for o, id := range shifts {
		owner := cashier
		if o == second {
			owner = away
		}
		exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at) VALUES($1,$2,$3,'MC','open',now() - interval '1 hour')`, id, o, owner)
	}
	// send posts one batch item as user and returns the accepted result.
	send := func(user, at, kind, uid string, payload map[string]any) map[string]any {
		cur.Helper()
		item := map[string]any{"type": kind, "idempotencyKey": device + ":" + uid, "payload": payload,
			"envelope": map[string]any{"v": 1, "outletId": at, "userId": user, "deviceId": device,
				"capturedAt": time.Now().UTC().Format(time.RFC3339Nano), "shiftId": shifts[at]}}
		code, out, raw := do(tokens[user], http.MethodPost, "/sync/batch", at, map[string]any{"items": []any{item}})
		if code != http.StatusOK {
			cur.Fatalf("batch %d %s", code, raw)
		}
		res := out["data"].(map[string]any)["results"].([]any)[0].(map[string]any)
		if res["status"] != "ok" {
			cur.Fatalf("%s result = %v, want ok", kind, res)
		}
		return res
	}
	// salePayload is one bottle at price, paid in cash.
	salePayload := func(price float64) map[string]any {
		return map[string]any{"orderUuid": newID(), "deviceId": device, "paymentMethod": "cash", "amountPaid": price,
			"tenders": []any{map[string]any{"method": "cash", "amount": price}},
			"items": []any{map[string]any{"productId": product, "productName": "MC parfum", "variantSize": size,
				"price": price, "quantity": 1, "subtotal": price}}}
	}
	// sell sends a sale of one bottle; another price than the list's 100000 is marked.
	sell := func(user, at string, price float64) string {
		cur.Helper()
		p := salePayload(price)
		return send(user, at, "order", p["orderUuid"].(string), p)["orderId"].(string)
	}
	voidBody := func(mode string) map[string]any {
		b := map[string]any{"reasonCode": "salah_barang", "mode": mode, "clientVoidUuid": newID()}
		if mode == "replace" {
			b["replacement"] = map[string]any{}
		}
		return b
	}
	// backoffice voids (none, later) or corrects (replace) a sale in the Backoffice and returns the replacement.
	backoffice := func(user, id, mode string) string {
		cur.Helper()
		code, out, raw := do(tokens[user], http.MethodPost, "/orders/"+id+"/void", outlet, voidBody(mode))
		if code != http.StatusOK {
			cur.Fatalf("void %s: %d %s", mode, code, raw)
		}
		v := out["data"].(map[string]any)["void"].(map[string]any)
		repl, _ := v["replacementOrderId"].(string)
		return repl
	}
	// later is the tablet's "Buat pengganti" of a sale voided with mode later.
	later := func(user, original string) string {
		cur.Helper()
		p := salePayload(1000)
		p["replacesOrderId"] = original
		return send(user, outlet, "order", p["orderUuid"].(string), p)["orderId"].(string)
	}
	// check returns the status and the error text.
	check := func(tk, id, note, at string) (int, string) {
		code, out, raw := do(tk, http.MethodPost, "/orders/"+id+"/marks/check", at, map[string]any{"note": note})
		if msg, ok := out["error"].(string); ok {
			return code, msg
		}
		if code == http.StatusOK && out["ok"] != true {
			return code, raw
		}
		return code, ""
	}
	want := func(name, tk, id string, status int, msg string) {
		cur.Helper()
		if code, got := check(tk, id, "sudah ditanya ke kasir", ""); code != status || (msg != "" && got != msg) {
			cur.Errorf("%s: %d %q, want %d %q", name, code, got, status, msg)
		}
	}
	stored := func(id string) string {
		return str(`SELECT concat_ws('|', COALESCE(marks_checked_by::text,'-'), COALESCE(marks_checked_by_name,'-'),
		              COALESCE(marks_check_note,'-'), COALESCE(marks_checked_at::text,'-')) FROM orders WHERE id=$1`, id)
	}
	const unchecked = "-|-|-|-"
	mark := func(id string) string {
		return str(`SELECT concat_ws('|', COALESCE(price_warning_reason,'-'), status) FROM orders WHERE id=$1`, id)
	}
	count := func(tk, at, query string) int {
		cur.Helper()
		code, out, raw := do(tk, http.MethodGet, "/order-marks/open-count"+query, at, nil)
		if code != http.StatusOK {
			cur.Fatalf("open count: %d %s", code, raw)
		}
		return int(out["data"].(map[string]any)["openCount"].(float64))
	}
	list := func(tk, at, query string) ([]any, int) {
		cur.Helper()
		code, out, raw := do(tk, http.MethodGet, "/orders?"+query, at, nil)
		if code != http.StatusOK {
			cur.Fatalf("orders?%s: %d %s", query, code, raw)
		}
		rows := out["data"].([]any)
		return rows, int(out["meta"].(map[string]any)["total"].(float64))
	}
	listed := func(query, id string) bool {
		cur.Helper()
		rows, _ := list(tokens[adminB], "", query+"&limit=200")
		for _, row := range rows {
			if row.(map[string]any)["id"] == id {
				return true
			}
		}
		return false
	}

	run("the people of the sale cannot close its mark", func(t *testing.T) {
		// A Backoffice correction keeps the cashier; the corrector is only named on the void.
		first := sell(cashier, outlet, 1000)
		corrected := backoffice(spvA, first, "replace")
		if got := mark(corrected); got != "list_price_differs|completed" {
			t.Fatalf("Backoffice correction = %s", got)
		}
		want("cashier", tokens[cashier], corrected, http.StatusForbidden, "")
		want("Backoffice corrector", tokens[spvA], corrected, http.StatusForbidden, msgInvolved)

		// "Buat pengganti": one person voids in the Backoffice, another makes the replacement on the tablet.
		first = sell(cashier, outlet, 1000)
		backoffice(spvB, first, "later")
		replaced := later(spvC, first)
		want("later corrector", tokens[spvC], replaced, http.StatusForbidden, msgInvolved)
		want("who voided for later", tokens[spvB], replaced, http.StatusForbidden, msgInvolved)
		if got := stored(corrected) + stored(replaced); got != unchecked+unchecked {
			t.Errorf("refused checks stored %s", got)
		}
		want("another supervisor", tokens[spvA], replaced, http.StatusOK, "")

		// Two corrections: the first sale's cashier is only the cashier of the first sale.
		root := sell(spvA, outlet, 1000)
		backoffice(spvB, root, "later")
		middle := later(spvC, root)
		last := backoffice(spvC, middle, "replace")
		want("cashier of the first sale", tokens[spvA], last, http.StatusForbidden, msgInvolved)
		want("voider of the first sale", tokens[spvB], last, http.StatusForbidden, msgInvolved)
		want("an admin who was not part of it", tokens[adminB], last, http.StatusOK, "")

		own := sell(adminA, outlet, 1000)
		want("admin with an own sale", tokens[adminA], own, http.StatusForbidden, msgInvolved)
		want("another admin", tokens[adminB], own, http.StatusOK, "")

		// Whoever recorded the follow-up of a void, also when the replacement names another cashier.
		voided, voidID, replacement := newID(), newID(), newID()
		order := `INSERT INTO orders(id,order_uuid,order_number,idempotency_key,outlet_id,cashier_id,cashier_name,subtotal,total,
		          payment_method,status,price_warning_reason,replaces_order_id) VALUES($1,$1,$2,$2,$3,$4,'MC',1,1,'cash',$5,$6,$7)`
		exec(order, voided, "MC-F1", outlet, cashier, "cancelled", nil, nil)
		exec(`INSERT INTO order_voids(id,order_id,outlet_id,business_date,after_close,counted_in_close,source,authority,mode,reason_code,
		        original_total,original_payment_method,original_tenders,visit_reversed,erp_document_key)
		      VALUES($1,$2,$3,current_date,false,false,'pos','own_shift','later','salah_barang',1,'cash','[]'::jsonb,false,'mc:f1')`, voidID, voided, outlet)
		exec(order, replacement, "MC-F2", outlet, cashier, "completed", "list_price_differs", voided)
		exec(`INSERT INTO order_void_followups(void_id,kind,replacement_order_id,actor) VALUES($1,'replacement',$2,$3)`, voidID, replacement, spvC)
		want("who recorded the follow-up", tokens[spvC], replacement, http.StatusForbidden, msgInvolved)
		want("somebody else", tokens[spvB], replacement, http.StatusOK, "")
	})

	run("a correction does not close its own mark", func(t *testing.T) {
		// atOldTotal is a tablet's correction at the list price that keeps the 1000 the sale took.
		atOldTotal := func() map[string]any {
			p := salePayload(100000)
			p["amountPaid"], p["tenders"] = 1000, []any{map[string]any{"method": "cash", "amount": 1000}}
			return p
		}
		for _, way := range []struct {
			name     string
			correct  func(first string) string
			involved []string // who corrected, and may not check the replacement
			stored   string   // price reason|correction amount
		}{
			{"the tablet's correction", func(first string) string {
				p := atOldTotal()
				p["correctionTarget"] = "original_total"
				uid := newID()
				res := send(spvA, outlet, "void", uid, map[string]any{"orderId": first, "reasonCode": "salah_barang", "mode": "replace",
					"orderNumber": "MC", "total": 1000, "deviceId": device, "orderUuid": uid, "replacement": p})
				return res["replacementOrderId"].(string)
			}, []string{spvA}, "replaces_marked_sale|-99000"},
			{"cancelled for later, replaced on the tablet", func(first string) string {
				backoffice(spvA, first, "later")
				p := atOldTotal()
				p["replacesOrderId"] = first
				return send(spvC, outlet, "order", p["orderUuid"].(string), p)["orderId"].(string)
			}, []string{spvA, spvC}, "replaces_marked_sale|-99000"},
			// The Backoffice copies the lines, so the replacement keeps their own mark.
			{"corrected in the Backoffice", func(first string) string {
				return backoffice(spvA, first, "replace")
			}, []string{spvA}, "list_price_differs|0"},
		} {
			first := sell(cashier, outlet, 1000)
			before := count(tokens[spvB], "", "")
			replacement := way.correct(first)
			if got := str(`SELECT concat_ws('|', COALESCE(price_warning_reason,'-'), correction_amount::text) FROM orders WHERE id=$1`, replacement); got != way.stored {
				t.Errorf("%s: replacement = %s, want %s", way.name, got, way.stored)
			}
			// The cancelled sale is no longer open, and its replacement is.
			if got := count(tokens[spvB], "", ""); got != before || !listed("mark=open", replacement) || listed("mark=open", first) {
				t.Errorf("%s: open count %d (was %d), replacement listed %v, cancelled sale listed %v", way.name, got, before,
					listed("mark=open", replacement), listed("mark=open", first))
			}
			for _, who := range way.involved {
				want(way.name+": who corrected", tokens[who], replacement, http.StatusForbidden, msgInvolved)
			}
			want(way.name+": another supervisor", tokens[spvB], replacement, http.StatusOK, "")
			if got := count(tokens[spvB], "", ""); got != before-1 {
				t.Errorf("%s: open count = %d after the check, was %d", way.name, got, before)
			}
			if listed("mark=open", replacement) || !listed("mark=checked", replacement) {
				t.Errorf("%s: the checked sale must move from open to checked", way.name)
			}
		}
	})

	run("right and outlet", func(t *testing.T) {
		id := sell(cashier, outlet, 1000)
		want("supervisor of another outlet", tokens[away], id, http.StatusNotFound, "not found")
		want("malformed id", tokens[spvA], "bukan-id", http.StatusNotFound, "not found")
		want("unknown id", tokens[spvA], newID(), http.StatusNotFound, "not found")
		want("manager without the right", tokens[plain], id, http.StatusForbidden, "")
		want("cashier with the right", cashierWithRight, id, http.StatusForbidden, "")
		for _, tk := range []string{tokens[plain], cashierWithRight, tokens[cashier]} {
			if code, _, raw := do(tk, http.MethodGet, "/order-marks/open-count", "", nil); code != http.StatusForbidden {
				t.Errorf("open count without the right: %d %s", code, raw)
			}
		}
		for note, msg := range map[string]string{
			"": "Alasan wajib diisi.", " \n\t ": "Alasan wajib diisi.",
			strings.Repeat("é", 501): "Alasan maksimal 500 karakter.",
		} {
			if code, got := check(tokens[spvA], id, note, ""); code != http.StatusBadRequest || got != msg {
				t.Errorf("note of %d letters: %d %q, want 400 %q", len([]rune(note)), code, got, msg)
			}
		}
		if code, got := check(tokens[spvA], id, strings.Repeat("a", 17<<10), ""); code != http.StatusRequestEntityTooLarge {
			t.Errorf("oversized body: %d %q, want 413", code, got)
		}
		if got := stored(id); got != unchecked {
			t.Fatalf("refused checks stored %s", got)
		}
		unmarked := sell(cashier, outlet, 100000)
		want("unmarked sale", tokens[spvA], unmarked, http.StatusConflict, msgUnmarked)
		long := strings.Repeat("é", 500)
		if code, got := check(tokens[spvA], id, "  "+long+"\n", ""); code != http.StatusOK {
			t.Fatalf("check with a note of 500 letters: %d %q", code, got)
		}
		if got := str(`SELECT concat_ws('|', marks_checked_by::text, marks_checked_by_name, marks_check_note) FROM orders WHERE id=$1`, id); got != spvA+"|MC SPV A|"+long {
			t.Errorf("stored check = %s", got)
		}
	})

	run("the reads show the mark of a line and the check", func(t *testing.T) {
		id := sell(cashier, outlet, 1000)
		plainID := sell(cashier, outlet, 100000)
		older := sell(cashier, outlet, 1000)
		// A real older price needs a price change; this is what such a line holds.
		exec(`UPDATE order_items SET mark_reason='older_list_price', old_price_until='2027-01-01T02:00:00Z' WHERE order_id=$1`, older)
		read := func(id string) (map[string]any, []map[string]any) {
			t.Helper()
			code, out, raw := do(tokens[spvA], http.MethodGet, "/orders/"+id, "", nil)
			if code != http.StatusOK {
				t.Fatalf("order: %d %s", code, raw)
			}
			o := out["data"].(map[string]any)
			var lines []map[string]any
			for _, item := range o["items"].([]any) {
				lines = append(lines, item.(map[string]any))
			}
			return o, lines
		}
		_, lines := read(older)
		until, _ := time.Parse(time.RFC3339, fmt.Sprint(lines[0]["oldPriceUntil"]))
		if lines[0]["markReason"] != "older_list_price" || !until.Equal(time.Date(2027, 1, 1, 2, 0, 0, 0, time.UTC)) {
			t.Errorf("line at an older price = %v", lines[0])
		}
		o, lines := read(id)
		if lines[0]["markReason"] != "list_price_differs" || lines[0]["listPrice"] != float64(100000) {
			t.Errorf("line at another price = %v", lines[0])
		}
		if _, ok := o["markCheck"]; ok {
			t.Errorf("unchecked sale carries markCheck %v", o["markCheck"])
		}
		want("check", tokens[spvA], id, http.StatusOK, "")
		o, _ = read(id)
		c, _ := o["markCheck"].(map[string]any)
		at, _ := time.Parse(time.RFC3339, fmt.Sprint(c["checkedAt"]))
		if c["checkedByName"] != "MC SPV A" || c["note"] != "sudah ditanya ke kasir" || time.Since(at) > time.Minute {
			t.Errorf("markCheck = %v", c)
		}

		// A gift without a reason, beside a paid bottle.
		p := salePayload(100000)
		free := maps.Clone(p["items"].([]any)[0].(map[string]any))
		free["price"], free["subtotal"], free["isReward"] = 0, 0, true
		p["items"] = append(p["items"].([]any), free)
		_, lines = read(send(cashier, outlet, "order", p["orderUuid"].(string), p)["orderId"].(string))
		if lines[1]["markReason"] != "gift_no_reason" || lines[1]["giftListPrice"] != float64(100000) {
			t.Errorf("marked gift = %v", lines[1])
		}

		// A whole bundle at another price than the set 850000: each of its pieces has the mark.
		const bundle = "00000000-0000-4000-9f00-000000000022"
		exec(`INSERT INTO products(id,name) VALUES($1,'MC juara')`, bundle)
		exec(`INSERT INTO bundle_prices(line,size,price) VALUES('','120ml',795000),('EXTRAIT DE PARFUM','120ml',850000)`)
		var pieces []any
		for i, piece := range []struct {
			size, role, category string
			price, share         int
		}{
			{"120ml EXTRAIT DE PARFUM", "large", "EXT", 1200000, 667551},
			{"10ml ATOMIZER", "atomizer", "ATOMIZER", 250000, 139072},
			{"2ml EXTRAIT DE PARFUM", "vial", "EXT", 60000, 33377},
		} {
			exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
			      VALUES($1,$2,$3,0,$4,$4,$5)`, bundle, piece.size, piece.price, fmt.Sprintf("mc-piece-%d", i), piece.category)
			exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,$3,100)`, outlet, bundle, piece.size)
			pieces = append(pieces, map[string]any{"productId": bundle, "productName": "MC juara", "variantSize": piece.size,
				"price": piece.share, "quantity": 1, "subtotal": piece.share, "bundleGroup": 1, "bundleRole": piece.role,
				"bundlePrice": 840000, "bundleBasisPrice": piece.price})
		}
		p = salePayload(840000)
		p["items"] = pieces
		_, lines = read(send(cashier, outlet, "order", p["orderUuid"].(string), p)["orderId"].(string))
		listPrices := 0.0
		for _, line := range lines {
			price, _ := line["listPrice"].(float64)
			listPrices += price
			if line["markReason"] != "bundle_price_differs" {
				t.Errorf("bundle piece = %v", line)
			}
		}
		if len(lines) != 3 || listPrices != 850000 {
			t.Errorf("%d pieces with list prices of %v, want 3 of 850000", len(lines), listPrices)
		}

		o, lines = read(plainID)
		for _, field := range []string{"markReason", "giftListPrice", "oldPriceUntil"} {
			if _, ok := lines[0][field]; ok {
				t.Errorf("unmarked line carries %s", field)
			}
		}
		if _, ok := o["markCheck"]; ok {
			t.Error("unmarked sale carries markCheck")
		}
	})

	run("a repeated request and a second person", func(t *testing.T) {
		id := sell(cashier, outlet, 1000)
		want("first", tokens[spvA], id, http.StatusOK, "")
		before := stored(id)
		want("the same again", tokens[spvA], id, http.StatusOK, "")
		if code, got := check(tokens[spvA], id, "alasan lain", ""); code != http.StatusConflict || got != msgChecked("MC SPV A") {
			t.Errorf("same person, other note: %d %q", code, got)
		}
		want("another person, same note", tokens[spvB], id, http.StatusConflict, msgChecked("MC SPV A"))
		if got := stored(id); got != before {
			t.Errorf("stored check = %s, was %s", got, before)
		}
	})

	// waiting blocks until n statements of the server wait for a lock.
	waiting := func(n int) {
		cur.Helper()
		for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
			var got int
			if err := pool.QueryRow(ctx, `SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'`).Scan(&got); err != nil {
				cur.Fatal(err)
			}
			if got >= n {
				return
			}
			if time.Now().After(deadline) {
				cur.Fatalf("only %d statements wait for a lock, want %d", got, n)
			}
		}
	}
	type answer struct {
		code int
		msg  string
	}

	run("two people at once", func(t *testing.T) {
		id := sell(cashier, outlet, 1000)
		hold, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Rollback(ctx)
		if _, err := hold.Exec(ctx, `SELECT 1 FROM orders WHERE id=$1 FOR NO KEY UPDATE`, id); err != nil {
			t.Fatal(err)
		}
		people := []struct{ id, name string }{{spvA, "MC SPV A"}, {spvB, "MC SPV B"}}
		answers := make([]chan answer, len(people))
		for i, p := range people {
			answers[i] = make(chan answer, 1)
			go func() {
				code, msg := check(tokens[p.id], id, "alasan "+p.name, "")
				answers[i] <- answer{code, msg}
			}()
		}
		waiting(2)
		if err := hold.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		got := []answer{<-answers[0], <-answers[1]}
		winner := 0
		if got[0].code != http.StatusOK {
			winner = 1
		}
		if got[winner].code != http.StatusOK || got[1-winner] != (answer{http.StatusConflict, msgChecked(people[winner].name)}) {
			t.Fatalf("answers = %+v", got)
		}
		if reason := str(`SELECT concat_ws('|', marks_checked_by_name, marks_check_note) FROM orders WHERE id=$1`, id); reason != people[winner].name+"|alasan "+people[winner].name {
			t.Errorf("stored = %s", reason)
		}
	})

	run("a check and a cancellation at the same moment", func(t *testing.T) {
		// A cancellation that holds the sale: the check waits for it and then sees a cancelled sale.
		id := sell(cashier, outlet, 1000)
		hold, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Rollback(ctx)
		if _, err := hold.Exec(ctx, `UPDATE orders SET status='cancelled' WHERE id=$1`, id); err != nil {
			t.Fatal(err)
		}
		done := make(chan answer, 1)
		go func() {
			code, msg := check(tokens[spvA], id, "sudah ditanya ke kasir", "")
			done <- answer{code, msg}
		}()
		waiting(1)
		if err := hold.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		if got := <-done; got != (answer{http.StatusConflict, msgCancelled}) {
			t.Errorf("check after the cancellation = %+v", got)
		}
		if got := stored(id); got != unchecked {
			t.Errorf("cancelled sale stored %s", got)
		}

		// The real routes against each other: whichever comes first, neither fails on the database.
		for i := range 12 {
			id := sell(cashier, outlet, 1000)
			body := voidBody("none")
			start := make(chan struct{})
			var checked, voided answer
			var wg sync.WaitGroup
			wg.Add(2)
			go func() {
				defer wg.Done()
				<-start
				checked.code, checked.msg = check(tokens[spvA], id, "sudah ditanya ke kasir", "")
			}()
			go func() {
				defer wg.Done()
				<-start
				code, _, raw := do(tokens[spvB], http.MethodPost, "/orders/"+id+"/void", outlet, body)
				voided = answer{code, raw}
			}()
			close(start)
			wg.Wait()
			storedCheck := stored(id) != unchecked
			if voided.code != http.StatusOK || mark(id) != "list_price_differs|cancelled" {
				t.Fatalf("round %d: void = %+v, sale %s", i, voided, mark(id))
			}
			if !(checked.code == http.StatusOK && storedCheck) && !(checked == (answer{http.StatusConflict, msgCancelled}) && !storedCheck) {
				t.Fatalf("round %d: check = %+v, stored %s", i, checked, stored(id))
			}
		}
	})

	run("a closed check is final, the sale is not", func(t *testing.T) {
		refunded, voided := sell(cashier, outlet, 1000), sell(cashier, outlet, 1000)
		for _, id := range []string{refunded, voided} {
			want("check", tokens[spvB], id, http.StatusOK, "")
			for _, set := range []string{`marks_check_note='lain'`, `marks_checked_at=NULL`, `price_warning_reason=NULL`,
				`marks_checked_by=gen_random_uuid()`, `marks_checked_by_name='lain'`, `gift_warning_reason='gift_no_reason'`} {
				if _, err := pool.Exec(ctx, `UPDATE orders SET `+set+` WHERE id=$1`, id); err == nil || !strings.Contains(err.Error(), "cannot be changed") {
					t.Errorf("%s: err = %v", set, err)
				}
			}
		}
		if code, _, raw := do(tokens[spvA], http.MethodPost, "/orders/"+refunded+"/refund", outlet, map[string]any{"reason": "MC"}); code != http.StatusCreated {
			t.Errorf("refund of a checked sale: %d %s", code, raw)
		}
		backoffice(spvA, voided, "none")
		if mark(refunded) != "list_price_differs|refunded" || mark(voided) != "list_price_differs|cancelled" {
			t.Errorf("sales = %s, %s", mark(refunded), mark(voided))
		}
		// The earlier check stays visible.
		if !listed("mark=checked", voided) || !listed("mark=checked", refunded) {
			t.Error("checked sales left the checked list")
		}
		// A lost answer stays safe to repeat after the sale was cancelled.
		before := stored(voided)
		want("the same again after the cancellation", tokens[spvB], voided, http.StatusOK, "")
		want("another person after the cancellation", tokens[spvA], voided, http.StatusConflict, msgChecked("MC SPV B"))
		if got := stored(voided); got != before {
			t.Errorf("stored check = %s, was %s", got, before)
		}
	})

	run("cancelled sales and their replacements", func(t *testing.T) {
		id := sell(cashier, outlet, 1000)
		before := count(tokens[adminB], "", "")
		backoffice(spvA, id, "none")
		if got := count(tokens[adminB], "", ""); got != before-1 || listed("mark=open", id) {
			t.Errorf("cancelled sale: count %d (was %d), listed %v", got, before, listed("mark=open", id))
		}
		want("cancelled sale", tokens[spvB], id, http.StatusConflict, msgCancelled)
		first := sell(cashier, outlet, 1000)
		want("check", tokens[spvB], first, http.StatusOK, "")
		replacement := backoffice(spvA, first, "replace")
		if !listed("mark=open", replacement) || stored(replacement) != unchecked {
			t.Error("the marked replacement of a checked sale must be open")
		}
	})

	run("a sale stored without the new columns is open", func(t *testing.T) {
		id := newID()
		before := count(tokens[adminB], "", "")
		exec(`INSERT INTO orders(id,order_uuid,order_number,idempotency_key,outlet_id,cashier_id,cashier_name,subtotal,total,
		      payment_method,status,gift_warning_reason) VALUES($1,$1,'MC-OLD','MC-OLD',$2,$3,'MC Kasir',1,1,'cash','completed','gift_no_reason')`,
			id, outlet, cashier)
		exec(`INSERT INTO order_items(order_id,product_id,product_name,variant_size,price,quantity,subtotal) VALUES($1,$2,'MC',$3,1,1,1)`, id, product, size)
		if got := count(tokens[adminB], "", ""); got != before+1 || !listed("mark=open", id) {
			t.Errorf("count %d (was %d), listed %v", got, before, listed("mark=open", id))
		}
		want("check", tokens[spvA], id, http.StatusOK, "")
	})

	run("outlets of a manager", func(t *testing.T) {
		there := sell(away, second, 1000)
		here, everywhere := count(tokens[spvA], "", ""), count(tokens[adminB], "", "")
		if got := count(tokens[wide], "", ""); got != here {
			t.Errorf("manager of two outlets counts %d on the first, want %d", got, here)
		}
		if got := count(tokens[wide], second, ""); got != everywhere-here || got < 1 {
			t.Errorf("after choosing the second outlet: %d, want %d", got, everywhere-here)
		}
		want("sale of the outlet that is not active", tokens[wide], there, http.StatusNotFound, "not found")
		if code, got := check(tokens[wide], there, "sudah ditanya ke kasir", second); code != http.StatusOK {
			t.Errorf("after choosing the outlet: %d %q", code, got)
		}
	})

	run("a check that the database aborts is tried again", func(t *testing.T) {
		id := sell(cashier, outlet, 1000)
		// A sequence keeps its value through a rollback: only the first attempt is aborted, as a deadlock would.
		exec(`CREATE SEQUENCE mc_attempts`)
		exec(`CREATE FUNCTION mc_abort_once() RETURNS trigger LANGUAGE plpgsql AS $$
		      BEGIN IF nextval('mc_attempts') = 1 THEN RAISE EXCEPTION 'MC' USING ERRCODE = '40P01'; END IF; RETURN NEW; END $$`)
		exec(`CREATE TRIGGER mc_abort_once BEFORE UPDATE OF marks_checked_at ON orders
		      FOR EACH ROW EXECUTE FUNCTION mc_abort_once()`)
		defer func() {
			exec(`DROP TRIGGER mc_abort_once ON orders`)
			exec(`DROP FUNCTION mc_abort_once()`)
			exec(`DROP SEQUENCE mc_attempts`)
		}()
		want("aborted once", tokens[spvA], id, http.StatusOK, "")
		if got := str(`SELECT last_value::text FROM mc_attempts`); got != "2" || stored(id) == unchecked {
			t.Errorf("attempts = %s, stored %s", got, stored(id))
		}
	})

	run("a manager of every outlet", func(t *testing.T) {
		there := sell(away, second, 1000)
		everywhere := count(tokens[adminB], "", "")
		if got := count(tokens[all], "", ""); got != everywhere {
			t.Errorf("without a chosen outlet: %d, want %d", got, everywhere)
		}
		want("sale of an outlet that is not the chosen one", tokens[spvA], there, http.StatusNotFound, "not found")
		if code, got := check(tokens[all], there, "sudah ditanya ke kasir", outlet); code != http.StatusNotFound {
			t.Errorf("with the first outlet chosen: %d %q, want 404", code, got)
		}
		want("any outlet when none is chosen", tokens[all], there, http.StatusOK, "")
	})

	run("a check drops the cached reads", func(t *testing.T) {
		mr := miniredis.RunT(t)
		rc := redis.NewClient(&redis.Options{Addr: mr.Addr()})
		t.Cleanup(func() { _ = rc.Close() })
		cached := New(read.New(pool), cache.NewFromClient(rc), nil, write.New(pool), nil, nil, nil)
		router := chi.NewRouter()
		router.Get("/orders", cached.Orders)
		router.Get("/reports/summary", cached.ReportSummary)
		router.Post("/orders/{id}/marks/check", cached.CheckSaleMarks)
		call := func(method, path, body string) (string, string) {
			t.Helper()
			r := httptest.NewRequest(method, path, strings.NewReader(body))
			c := context.WithValue(r.Context(), auth.CtxRole, "admin")
			w := httptest.NewRecorder()
			router.ServeHTTP(w, r.WithContext(context.WithValue(c, auth.CtxUserID, adminB)))
			if w.Code != http.StatusOK {
				t.Fatalf("%s %s = %d %s", method, path, w.Code, w.Body.String())
			}
			return w.Body.String(), w.Header().Get("X-Cache")
		}
		id := sell(cashier, outlet, 1000)
		const listPath, summaryPath = "/orders?mark=open&limit=200", "/reports/summary?mark=open"
		summary := func() (float64, string) {
			body, hit := call(http.MethodGet, summaryPath, "")
			var out struct{ Data map[string]any }
			if err := json.Unmarshal([]byte(body), &out); err != nil {
				t.Fatal(err)
			}
			return out.Data["grossOrders"].(float64), hit
		}
		call(http.MethodGet, listPath, "")
		before, _ := summary()
		rows, listHit := call(http.MethodGet, listPath, "")
		if _, hit := summary(); listHit != "HIT" || hit != "HIT" || !strings.Contains(rows, id) {
			t.Fatalf("before the check: list %s, summary %s", listHit, hit)
		}
		call(http.MethodPost, "/orders/"+id+"/marks/check", `{"note":"sudah ditanya ke kasir"}`)
		rows, listHit = call(http.MethodGet, listPath, "")
		after, hit := summary()
		if listHit != "MISS" || hit != "MISS" || strings.Contains(rows, id) || after != before-1 {
			t.Errorf("after the check: list %s, summary %s %v (was %v), still listed %v", listHit, hit, after, before, strings.Contains(rows, id))
		}
	})

	run("the number, the list, the export and the summary agree", func(t *testing.T) {
		openThere := sell(away, second, 1000)
		checkedThere := sell(away, second, 1000)
		want("check", tokens[adminB], checkedThere, http.StatusOK, "")
		number := str(`SELECT order_number FROM orders WHERE id=$1`, checkedThere)
		day := str(`SELECT business_date::text FROM orders WHERE id=$1`, checkedThere)
		yesterday := str(`SELECT ($1::date - 1)::text`, day)
		total := func(mark, outletID string, extra url.Values) int {
			t.Helper()
			q := url.Values{"mark": {mark}}
			if outletID != "" {
				q.Set("outletId", outletID)
			}
			for k, v := range extra {
				q[k] = v
			}
			_, listTotal := list(tokens[adminB], "", q.Encode())
			exported, exportTotal := list(tokens[adminB], "", q.Encode()+"&paging=keyset&limit=1000")
			code, out, raw := do(tokens[adminB], http.MethodGet, "/reports/summary?"+q.Encode(), "", nil)
			if code != http.StatusOK {
				t.Fatalf("summary: %d %s", code, raw)
			}
			summary := int(out["data"].(map[string]any)["grossOrders"].(float64))
			// The summary leaves cancelled sales out for every filter; only a checked sale can be one.
			cancelled := 0
			for _, row := range exported {
				if row.(map[string]any)["status"] == "cancelled" {
					cancelled++
				}
			}
			if mark == "open" && cancelled != 0 {
				t.Errorf("open holds %d cancelled sales", cancelled)
			}
			if exportTotal != listTotal || len(exported) != listTotal || summary != listTotal-cancelled {
				t.Errorf("%s: list %d, export %d of %d, summary %d, cancelled %d", q.Encode(), listTotal, len(exported), exportTotal, summary, cancelled)
			}
			return listTotal
		}
		for _, outletID := range []string{"", outlet, second} {
			query := ""
			if outletID != "" {
				query = "?outletId=" + outletID
			}
			if got, n := total("open", outletID, nil), count(tokens[adminB], "", query); got != n || n == 0 {
				t.Errorf("outlet %q: list %d, number %d", outletID, got, n)
			}
			total("checked", outletID, nil)
		}
		for _, mark := range []string{"open", "checked"} {
			all := total(mark, second, nil)
			if got := total(mark, second, url.Values{"dateFrom": {day}, "dateTo": {day}}); got != all || all == 0 {
				t.Errorf("%s on the day: %d of %d", mark, got, all)
			}
			if got := total(mark, second, url.Values{"dateTo": {yesterday}}); got != 0 {
				t.Errorf("%s before the day: %d", mark, got)
			}
		}
		if got := total("checked", "", url.Values{"q": {number}}); got != 1 {
			t.Errorf("checked by number: %d", got)
		}
		if got := total("open", "", url.Values{"q": {number}}); got != 0 {
			t.Errorf("open by a checked number: %d", got)
		}
		openNumber := url.Values{"q": {str(`SELECT order_number FROM orders WHERE id=$1`, openThere)}}
		if open, checked := total("open", "", openNumber), total("checked", "", openNumber); open != 1 || checked != 0 {
			t.Errorf("by an open number: open %d, checked %d", open, checked)
		}
		for _, path := range []string{"/orders?mark=semua", "/reports/summary?mark=semua"} {
			if code, _, raw := do(tokens[adminB], http.MethodGet, path, "", nil); code != http.StatusBadRequest {
				t.Errorf("%s: %d %s", path, code, raw)
			}
		}
	})

	run("the indexes serve the reads", func(t *testing.T) {
		exec(`INSERT INTO orders(id,order_uuid,order_number,idempotency_key,outlet_id,cashier_id,cashier_name,subtotal,total,payment_method,status)
		      SELECT g.id, g.id, 'MC-B'||n, 'MC-B'||n, $1, $2, 'MC Kasir', 1, 1, 'cash', 'completed'
		        FROM generate_series(1,600) n CROSS JOIN LATERAL (SELECT gen_random_uuid() AS id WHERE n > 0) g`, outlet, cashier)
		exec(`ANALYZE orders`)
		plan := func(drop, path, index string) {
			t.Helper()
			trace.mu.Lock()
			trace.sql = ""
			trace.mu.Unlock()
			if code, _, raw := do(tokens[spvA], http.MethodGet, path, "", nil); code != http.StatusOK {
				t.Fatalf("%s: %d %s", path, code, raw)
			}
			trace.mu.Lock()
			sql, args := trace.sql, trace.args
			trace.mu.Unlock()
			if sql == "" {
				t.Fatalf("%s: no statement reads the marks", path)
			}
			tx, err := pool.Begin(ctx)
			if err != nil {
				t.Fatal(err)
			}
			defer tx.Rollback(ctx)
			for _, q := range []string{drop, `SET LOCAL enable_seqscan=off`} {
				if q == "" {
					continue
				}
				if _, err := tx.Exec(ctx, q); err != nil {
					t.Fatal(err)
				}
			}
			rows, err := tx.Query(ctx, "EXPLAIN "+sql, args...)
			if err != nil {
				t.Fatal(err)
			}
			lines, err := pgx.CollectRows(rows, pgx.RowTo[string])
			if err != nil {
				t.Fatal(err)
			}
			if got := strings.Join(lines, "\n"); !strings.Contains(got, index) {
				t.Errorf("%s does not use %s:\n%s", path, index, got)
			}
		}
		// Both indexes fit the open marks, so the wider one is taken away first.
		plan(`DROP INDEX idx_orders_marked`, "/order-marks/open-count", "idx_orders_marks_open")
		plan(`DROP INDEX idx_orders_marked`, "/orders?mark=open", "idx_orders_marks_open")
		plan("", "/orders?mark=checked", "idx_orders_marked")
	})
}
