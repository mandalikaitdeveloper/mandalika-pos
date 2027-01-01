package handlers

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/coverage"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/rules"
	"github.com/mandalika/pos-backend/internal/service"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// A transfer counted with a difference waits for a second person while stock approval is on
// (TRR). Opt-in only, same isolation contract as the other gates.
func TestTransferReceiveRequestPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "TRR", 26505)
	const (
		outA     = "00000000-0000-4000-8f00-00000000000a" // destination
		outB     = "00000000-0000-4000-8f00-00000000000b" // source
		outC     = "00000000-0000-4000-8f00-00000000000c"
		wh       = "00000000-0000-4000-8f00-0000000000f1"
		prod     = "00000000-0000-4000-8f00-0000000000d1"
		adminU   = "00000000-0000-4000-8f00-000000000001"
		counter  = "00000000-0000-4000-8f00-000000000002"
		creator  = "00000000-0000-4000-8f00-000000000003"
		sender   = "00000000-0000-4000-8f00-000000000004"
		approver = "00000000-0000-4000-8f00-000000000005"
		mgrC     = "00000000-0000-4000-8f00-000000000006"
		cashA    = "00000000-0000-4000-8f00-000000000007"
		mgrB     = "00000000-0000-4000-8f00-000000000008"
		pin      = "4321"
	)
	exec := func(t testing.TB, sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
	}
	str := func(t testing.TB, sql string, args ...any) (s string) {
		t.Helper()
		if err := pool.QueryRow(ctx, sql, args...).Scan(&s); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		return
	}
	hash, err := rules.HashPassword(pin)
	if err != nil {
		t.Fatal(err)
	}
	exec(t, `INSERT INTO outlets(id,name) VALUES($1,'TRR A'),($2,'TRR B'),($3,'TRR C')`, outA, outB, outC)
	exec(t, `INSERT INTO warehouses(id,name,is_active) VALUES($1,'TRR gudang',true)`, wh)
	for _, u := range []struct{ id, role, outlet string }{
		{adminU, "admin", ""}, {counter, "manager", outA}, {creator, "manager", outA}, {sender, "manager", outA},
		{approver, "manager", outA}, {mgrC, "manager", outC}, {cashA, "cashier", outA},
		{mgrB, "manager", outB},
	} {
		exec(t, `INSERT INTO users(id,email,password_hash,display_name,role,outlet_id) VALUES($1,$2,'x',$2,$3,NULLIF($4,'')::uuid)`,
			u.id, u.id+"@example.invalid", u.role, u.outlet)
	}
	exec(t, `UPDATE users SET receive_pin_hash=$2, receive_pin_set_at=now() WHERE id=$1`, adminU, hash)
	exec(t, `UPDATE app_settings SET receive_approver_roles='{manager}' WHERE id=1`)
	exec(t, `INSERT INTO products(id,name) VALUES($1,'TRR product')`, prod)
	exec(t, `INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,'M',100000,0,'TRR1'),($1,'L',100000,0,'TRR2')`, prod)

	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	eng := syncpkg.New(pool, rd, svc, wr)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, eng, nil)
	secret := []byte("TRR-INTEGRATION-SYNTHETIC-KEY-012345678")
	token := func(uid, role, home string) string {
		cov := coverage.Coverage{}
		if home != "" {
			cov.OutletIDs = []string{home}
		}
		tok, err := auth.IssueAccessCov(secret, time.Hour, uid, role, home, []string{"manage_inventory"}, 0, cov)
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	asAdmin, asCounter, asCreator := token(adminU, "admin", ""), token(counter, "manager", outA), token(creator, "manager", outA)
	asSender, asApprover, asC := token(sender, "manager", outA), token(approver, "manager", outA), token(mgrC, "manager", outC)
	asCashier, asB := token(cashA, "cashier", outA), token(mgrB, "manager", outB)
	asSecond := token(counter, "manager", outA) // the requester of a tablet receipt is the cashier

	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: secret}))
	router.Post("/sync/batch", h.SyncBatch)
	router.Post("/sync/transfer-receive-approvals", h.CreateTransferReceiveApproval)
	router.Get("/sync/inbound-transfers", h.GetInboundTransfers)
	router.Get("/inventory/approvals", h.ListInventoryApprovals)
	router.Get("/inventory/count-readiness", h.CountReadiness)
	router.Get("/transfers/{id}", h.Transfer)
	router.Post("/transfers/{id}/receive", h.ReceiveTransfer)
	router.Post("/transfers/{id}/receive/approve", h.ApproveTransferReceive)
	router.Post("/transfers/{id}/receive/reject", h.RejectTransferReceive)
	router.Post("/transfers/{id}/cancel", h.CancelTransfer)

	var mu sync.Mutex
	keyN := 0
	newKey := func() string {
		mu.Lock()
		defer mu.Unlock()
		keyN++
		return fmt.Sprintf("trr-dev:key-%d", keyN)
	}
	serve := func(tok, key, method, path string, body any) (int, string) {
		raw := ""
		if body != nil {
			b, _ := json.Marshal(body)
			raw = string(b)
		}
		r := httptest.NewRequest(method, path, strings.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Idempotency-Key", key)
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w.Code, w.Body.String()
	}
	want := func(t *testing.T, code int, tok, method, path string, body any) string {
		t.Helper()
		got, out := serve(tok, newKey(), method, path, body)
		if got != code {
			t.Fatalf("%s %s = %d %s, want %d", method, path, got, out, code)
		}
		return out
	}

	stockA := func(t *testing.T) string {
		return str(t, `SELECT COALESCE((SELECT stock FROM outlet_variant_stock WHERE outlet_id=$1 AND product_id=$2 AND variant_size='M'),0)::text`, outA, prod)
	}
	// state is what a held or refused receipt must leave alone.
	state := func(t *testing.T, id string) string {
		return str(t, `SELECT concat_ws('|', status, received_at IS NOT NULL,
			(SELECT string_agg(coalesce(received_qty::text,'-'), ',' ORDER BY product_id, variant_size, id) FROM transfer_items
				WHERE transfer_id=t.id),
			(SELECT string_agg(outlet_id::text||'='||stock, ',' ORDER BY outlet_id, product_id, variant_size) FROM outlet_variant_stock),
			(SELECT count(*) FROM stock_movements)) FROM transfers t WHERE id=$1`, id)
	}
	pendingID := func(t *testing.T, id string) string {
		return str(t, `SELECT id::text FROM transfer_receive_requests WHERE transfer_id=$1 AND status='pending_approval'`, id)
	}
	requests := func(t *testing.T, id string) string {
		return str(t, `SELECT coalesce(string_agg(status, ',' ORDER BY requested_at),'') FROM transfer_receive_requests WHERE transfer_id=$1`, id)
	}
	version := func(t *testing.T) string {
		return str(t, `SELECT coalesce((SELECT version FROM content_versions WHERE outlet_id=$1),0)::text`, outA)
	}
	queued := func(t *testing.T, id string) bool {
		return strings.Contains(want(t, 200, asApprover, "GET", "/inventory/approvals?kind=transfer_receive&limit=200", nil), id)
	}
	approvalOn := func(t *testing.T, on bool) {
		exec(t, `UPDATE app_settings SET inventory_approval_required=$1 WHERE id=1`, on)
	}
	// sent makes a transfer B -> A of qty bottles, created and sent by two different managers.
	sent := func(t *testing.T, qty int) string {
		t.Helper()
		exec(t, `INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'M',1000)
			ON CONFLICT (outlet_id,product_id,variant_size) DO UPDATE SET stock=1000`, outB, prod)
		id, err := wr.CreateTransfer(ctx, creator, write.TransferCreate{
			Source: write.TransferLoc{Kind: "outlet", ID: outB}, Dest: write.TransferLoc{Kind: "outlet", ID: outA},
			Items: []write.TransferItemInput{{ProductID: prod, VariantSize: "M", Qty: qty}},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.SendTransferBy(ctx, id, sender); err != nil {
			t.Fatal(err)
		}
		return id
	}
	// sentTwo makes a transfer B -> A of m bottles of size M and l of size L.
	sentTwo := func(t *testing.T, product string, m, l int) string {
		t.Helper()
		exec(t, `INSERT INTO products(id,name) VALUES($1,'TRR two sizes') ON CONFLICT (id) DO NOTHING`, product)
		exec(t, `INSERT INTO product_variants(product_id,size,price,stock,sku)
			VALUES($1::uuid,'M',100000,0,$1::text||'-M'),($1::uuid,'L',100000,0,$1::text||'-L')`, product)
		exec(t, `INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'M',1000),($1,$2,'L',1000)`,
			outB, product)
		id, err := wr.CreateTransfer(ctx, creator, write.TransferCreate{
			Source: write.TransferLoc{Kind: "outlet", ID: outB}, Dest: write.TransferLoc{Kind: "outlet", ID: outA},
			Items: []write.TransferItemInput{{ProductID: product, VariantSize: "M", Qty: m}, {ProductID: product, VariantSize: "L", Qty: l}},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.SendTransferBy(ctx, id, sender); err != nil {
			t.Fatal(err)
		}
		return id
	}
	row := func(product, size string, qty int) map[string]any {
		return map[string]any{"productId": product, "variantSize": size, "receivedQty": qty}
	}
	stockOf := func(t *testing.T, product string) string {
		return str(t, `SELECT coalesce(string_agg(variant_size||'='||stock, ',' ORDER BY variant_size),'')
			FROM outlet_variant_stock WHERE outlet_id=$1 AND product_id=$2`, outA, product)
	}
	items := func(qty int) []map[string]any {
		return []map[string]any{{"productId": prod, "variantSize": "M", "receivedQty": qty}}
	}
	count := func(qty int) map[string]any {
		return map[string]any{"items": items(qty), "discrepancyReason": "selisih"}
	}
	// held receives qty on the Backoffice and expects it to wait.
	held := func(t *testing.T, id string, qty int) {
		t.Helper()
		before := state(t, id)
		out := want(t, 200, asCounter, "POST", "/transfers/"+id+"/receive", count(qty))
		if !strings.Contains(out, `"waitingApproval":true`) || state(t, id) != before || requests(t, id) == "" {
			t.Fatalf("not held: %s %s", out, state(t, id))
		}
	}
	decide := func(tok, id, what, request, note string) (int, string) {
		return serve(tok, newKey(), "POST", "/transfers/"+id+"/receive/"+what, map[string]any{"requestId": request, "note": note})
	}
	decided := func(t *testing.T, code int, tok, id, what, request, note string) {
		t.Helper()
		if got, out := decide(tok, id, what, request, note); got != code {
			t.Fatalf("%s = %d %s, want %d", what, got, out, code)
		}
	}
	mintItems := func(t *testing.T, id, key string, lines []map[string]any, reason string) map[string]any {
		t.Helper()
		out := want(t, 201, asCashier, "POST", "/sync/transfer-receive-approvals", map[string]any{
			"transferId": id, "idempotencyKey": key, "items": lines, "discrepancyReason": reason,
			"approverUserId": adminU, "pin": pin, "deviceId": "dev-1"})
		var v struct {
			Data struct {
				ApprovalGrantID string `json:"approvalGrantId"`
			} `json:"data"`
		}
		if err := json.Unmarshal([]byte(out), &v); err != nil || v.Data.ApprovalGrantID == "" {
			t.Fatalf("mint: %s %v", out, err)
		}
		return map[string]any{"transferId": id, "items": lines, "discrepancyReason": reason,
			"approverUserId": adminU, "approvalGrantId": v.Data.ApprovalGrantID}
	}
	mint := func(t *testing.T, id, key string, qty int) map[string]any {
		t.Helper()
		return mintItems(t, id, key, items(qty), "selisih")
	}
	batch := func(t *testing.T, key string, payload any) syncpkg.ItemResult {
		t.Helper()
		code, out := serve(asCashier, "", "POST", "/sync/batch", map[string]any{"items": []any{
			map[string]any{"type": "transfer_receive", "idempotencyKey": key, "payload": payload}}})
		var v struct {
			Data syncpkg.BatchResult `json:"data"`
		}
		if err := json.Unmarshal([]byte(out), &v); err != nil || code != 200 || len(v.Data.Results) != 1 {
			t.Errorf("batch: %d %s %v", code, out, err)
			return syncpkg.ItemResult{}
		}
		return v.Data.Results[0]
	}
	wantHeld := func(t *testing.T, r syncpkg.ItemResult) {
		t.Helper()
		if r.Status != "ok" || r.Transfer != nil || r.TandaTerimaNo != "" {
			t.Fatalf("want ok without a transfer, got %+v", r)
		}
	}

	t.Run("a product that stores a size twice shows one line", func(t *testing.T) {
		const twice = "00000000-0000-4000-8f00-0000000000d2"
		exec(t, `INSERT INTO products(id,name) VALUES($1,'TRR twice')`, twice)
		exec(t, `INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,'M',100000,0,'TRR3'),($1,'M',100000,0,'TRR4')`, twice)
		exec(t, `INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'M',10)`, outB, twice)
		id, err := wr.CreateTransfer(ctx, creator, write.TransferCreate{
			Source: write.TransferLoc{Kind: "outlet", ID: outB}, Dest: write.TransferLoc{Kind: "outlet", ID: outA},
			Items: []write.TransferItemInput{{ProductID: twice, VariantSize: "M", Qty: 3}},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.SendTransferBy(ctx, id, sender); err != nil {
			t.Fatal(err)
		}
		type line struct {
			ProductID   string `json:"productId"`
			VariantSize string `json:"variantSize"`
			SentQty     int    `json:"sentQty"`
		}
		type shown struct {
			ID    string `json:"id"`
			Items []line `json:"items"`
		}
		var one struct {
			Data shown `json:"data"`
		}
		var inbound struct {
			Data []shown `json:"data"`
		}
		if err := json.Unmarshal([]byte(want(t, 200, asCounter, "GET", "/transfers/"+id, nil)), &one); err != nil {
			t.Fatal(err)
		}
		if err := json.Unmarshal([]byte(want(t, 200, asCashier, "GET", "/sync/inbound-transfers", nil)), &inbound); err != nil {
			t.Fatal(err)
		}
		if len(one.Data.Items) != 1 || len(inbound.Data) != 1 || inbound.Data[0].ID != id || len(inbound.Data[0].Items) != 1 {
			t.Fatalf("detail %+v, inbound %+v", one.Data, inbound.Data)
		}
		got := []map[string]any{}
		for _, l := range one.Data.Items {
			got = append(got, map[string]any{"productId": l.ProductID, "variantSize": l.VariantSize, "receivedQty": l.SentQty})
		}
		want(t, 200, asCounter, "POST", "/transfers/"+id+"/receive", map[string]any{"items": got})
		if stock := str(t, `SELECT stock::text FROM outlet_variant_stock WHERE outlet_id=$1 AND product_id=$2`, outA, twice); stock != "3" {
			t.Fatalf("stock %s, want 3", stock)
		}
	})

	t.Run("a receipt names every line once", func(t *testing.T) {
		const product = "00000000-0000-4000-8f00-0000000000d3"
		id := sentTwo(t, product, 5, 3)
		var shown struct {
			Data struct {
				Items []struct {
					VariantSize string `json:"variantSize"`
					SKU         string `json:"sku"`
				} `json:"items"`
			} `json:"data"`
		}
		if err := json.Unmarshal([]byte(want(t, 200, asCounter, "GET", "/transfers/"+id, nil)), &shown); err != nil {
			t.Fatal(err)
		}
		skus := ""
		for _, i := range shown.Data.Items {
			skus += i.VariantSize + "=" + i.SKU + " "
		}
		if skus != "L="+product+"-L M="+product+"-M " {
			t.Fatalf("each line shows the SKU of its own size, got %s", skus)
		}
		m, l := row(product, "M", 5), row(product, "L", 3)
		before := state(t, id)
		for _, c := range []struct {
			text string
			body any
		}{
			{"Semua baris transfer wajib diisi", map[string]any{"items": []any{m}}},
			{"bukan bagian dari transfer ini", map[string]any{"items": []any{m, l, row(product, "XL", 1)}}},
			{"bukan bagian dari transfer ini", map[string]any{"items": []any{m, l, row(prod, "M", 1)}}},
			{"lebih dari sekali", map[string]any{"items": []any{m, m, l}}},
			{"Semua baris transfer wajib diisi", map[string]any{"items": []any{}}},
			{"Semua baris transfer wajib diisi", map[string]any{}},
		} {
			out := want(t, 400, asCounter, "POST", "/transfers/"+id+"/receive", c.body)
			if !strings.Contains(out, c.text) || state(t, id) != before || requests(t, id) != "" {
				t.Fatalf("%v: %s %s", c.body, out, state(t, id))
			}
		}
		want(t, 200, asCounter, "POST", "/transfers/"+id+"/receive", map[string]any{"items": []any{l, m}})
		if got := stockOf(t, product); got != "L=3,M=5" {
			t.Fatal(got)
		}
	})

	t.Run("a tablet receipt without a line goes to review", func(t *testing.T) {
		const product = "00000000-0000-4000-8f00-0000000000d4"
		id, key := sentTwo(t, product, 5, 3), newKey()
		one := []map[string]any{row(product, "M", 5)}
		payload := mintItems(t, id, key, one, "")
		before := state(t, id)
		// The same receipt sent again is answered the same way.
		for range 2 {
			r := batch(t, key, payload)
			if r.Status != "error" || r.Code != "rejected" || r.Retryable == nil || *r.Retryable ||
				!strings.Contains(r.Error, "Semua baris transfer wajib diisi") {
				t.Fatalf("%+v", r)
			}
		}
		if got := str(t, `SELECT (consumed_at IS NULL)::text FROM transfer_receive_approvals WHERE id=$1`, payload["approvalGrantId"]); got != "true" {
			t.Fatal("the refusal used up the approval")
		}
		if state(t, id) != before || requests(t, id) != "" ||
			!strings.Contains(want(t, 200, asCashier, "GET", "/sync/inbound-transfers", nil), id) {
			t.Fatalf("%s %s", state(t, id), requests(t, id))
		}
		again := newKey()
		both := []map[string]any{row(product, "M", 5), row(product, "L", 3)}
		if r := batch(t, again, mintItems(t, id, again, both, "")); r.Status != "ok" || stockOf(t, product) != "L=3,M=5" {
			t.Fatalf("%+v %s", r, stockOf(t, product))
		}
	})

	t.Run("approval off completes a difference at once", func(t *testing.T) {
		approvalOn(t, false)
		id := sent(t, 20)
		out := want(t, 200, asCounter, "POST", "/transfers/"+id+"/receive", count(18))
		if strings.Contains(out, "waitingApproval") || !strings.HasPrefix(state(t, id), "completed") || requests(t, id) != "" {
			t.Fatalf("%s %s", out, state(t, id))
		}
	})

	t.Run("approval on completes a full count at once", func(t *testing.T) {
		approvalOn(t, true)
		id := sent(t, 4)
		out := want(t, 200, asCounter, "POST", "/transfers/"+id+"/receive", map[string]any{"items": items(4)})
		if strings.Contains(out, "waitingApproval") || !strings.HasPrefix(state(t, id), "completed") || requests(t, id) != "" {
			t.Fatalf("%s %s", out, state(t, id))
		}
	})

	approvalOn(t, true)

	t.Run("a difference waits and approval books the count once", func(t *testing.T) {
		for _, c := range []struct{ sent, got int }{{20, 0}, {1, 50}} {
			id := sent(t, c.sent)
			before := stockA(t)
			held(t, id, c.got)
			if !queued(t, id) || stockA(t) != before {
				t.Fatalf("queue or stock: %s", stockA(t))
			}
			detail := want(t, 200, asApprover, "GET", "/transfers/"+id, nil)
			if !strings.Contains(detail, `"pendingReceive":{`) || !strings.Contains(detail, fmt.Sprintf(`"receivedQty":%d`, c.got)) {
				t.Fatalf("detail: %s", detail)
			}
			// Who took part, so a page can say why one of them has no Setujui.
			for _, field := range []string{`"createdBy":"` + creator, `"sentBy":"` + sender, `"requestedBy":"` + counter} {
				if !strings.Contains(detail, field) {
					t.Fatalf("detail lacks %s: %s", field, detail)
				}
			}
			if strings.Contains(detail, `"pinApprovedBy":"`) {
				t.Fatalf("a Backoffice receipt has no PIN: %s", detail)
			}
			request := pendingID(t, id)
			decided(t, 200, asApprover, id, "approve", request, "cek")
			decided(t, 409, asApprover, id, "approve", request, "")
			wantStock := str(t, `SELECT ($1::int + $2::int)::text`, before, c.got)
			if stockA(t) != wantStock || queued(t, id) || requests(t, id) != "approved" {
				t.Fatalf("stock %s want %s, %s", stockA(t), wantStock, requests(t, id))
			}
			if got := str(t, `SELECT concat_ws('|', t.status, t.received_by, i.received_qty, i.difference, t.discrepancy_reason)
				FROM transfers t JOIN transfer_items i ON i.transfer_id=t.id WHERE t.id=$1`, id); got !=
				fmt.Sprintf("completed|%s|%d|%d|selisih", counter, c.got, c.got-c.sent) {
				t.Fatal(got)
			}
			if strings.Contains(want(t, 200, asApprover, "GET", "/transfers/"+id, nil), `"pendingReceive":{`) {
				t.Fatal("a decided count still shows as pending")
			}
		}
	})

	t.Run("a waiting count of two sizes is approved", func(t *testing.T) {
		const product = "00000000-0000-4000-8f00-0000000000d5"
		id := sentTwo(t, product, 5, 3)
		want(t, 200, asCounter, "POST", "/transfers/"+id+"/receive", map[string]any{
			"items": []any{row(product, "M", 4), row(product, "L", 3)}, "discrepancyReason": "selisih"})
		decided(t, 200, asApprover, id, "approve", pendingID(t, id), "")
		if got := stockOf(t, product); got != "L=3,M=4" || !strings.HasPrefix(state(t, id), "completed") {
			t.Fatal(got, state(t, id))
		}
	})

	t.Run("an old transfer with two lines of one size is approved", func(t *testing.T) {
		const product = "00000000-0000-4000-8f00-0000000000d6"
		exec(t, `INSERT INTO products(id,name) VALUES($1,'TRR two lines')`, product)
		exec(t, `INSERT INTO product_variants(product_id,size,price,stock,sku) VALUES($1,'M',100000,0,'TRR6')`, product)
		exec(t, `INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'M',10)`, outB, product)
		id, err := wr.CreateTransfer(ctx, creator, write.TransferCreate{
			Source: write.TransferLoc{Kind: "outlet", ID: outB}, Dest: write.TransferLoc{Kind: "outlet", ID: outA},
			Items: []write.TransferItemInput{{ProductID: product, VariantSize: "M", Qty: 2}},
		})
		if err != nil {
			t.Fatal(err)
		}
		exec(t, `INSERT INTO transfer_items(transfer_id,product_id,variant_size,sent_qty) VALUES($1,$2,'M',3)`, id, product)
		if err := wr.SendTransferBy(ctx, id, sender); err != nil {
			t.Fatal(err)
		}
		// The apps show one number for both lines and send it once for each.
		want(t, 200, asCounter, "POST", "/transfers/"+id+"/receive", map[string]any{
			"items": []any{row(product, "M", 2), row(product, "M", 2)}, "discrepancyReason": "selisih"})
		decided(t, 200, asApprover, id, "approve", pendingID(t, id), "")
		if got := stockOf(t, product); got != "M=4" || !strings.HasPrefix(state(t, id), "completed") {
			t.Fatal(got, state(t, id))
		}
	})

	t.Run("only another person with the destination decides", func(t *testing.T) {
		elsewhere, id := sent(t, 1), sent(t, 5)
		held(t, id, 4)
		request, before := pendingID(t, id), state(t, id)
		for _, tok := range []string{asCounter, asCreator, asSender} {
			decided(t, 409, tok, id, "approve", request, "")
		}
		decided(t, 409, asCounter, id, "reject", request, "salah")
		decided(t, 403, asC, id, "approve", request, "")
		decided(t, 403, asC, id, "reject", request, "salah")
		// The source may see the transfer, but the count is decided at the destination.
		if _, out := decide(asB, id, "approve", request, ""); !strings.Contains(out, msgTransferDestReceives) {
			t.Fatalf("source: %s", out)
		}
		// The outlet and the right are not enough without an approver role.
		decided(t, 403, asCashier, id, "approve", request, "")
		decided(t, 403, asCashier, id, "reject", request, "salah")
		// The queue shows it to stock managers of the destination only.
		countsOnly, err := auth.IssueAccessCov(secret, time.Hour, approver, "manager", outA, []string{"manage_stock_count"}, 0,
			coverage.Coverage{OutletIDs: []string{outA}})
		if err != nil {
			t.Fatal(err)
		}
		for _, tok := range []string{asC, asB, countsOnly} {
			if strings.Contains(want(t, 200, tok, "GET", "/inventory/approvals?limit=200", nil), id) {
				t.Fatal("listed for someone who may not see it")
			}
		}
		decided(t, 400, asApprover, id, "reject", request, " ")
		decided(t, 404, asApprover, id, "approve", "00000000-0000-4000-8f00-0000000000ff", "")
		decided(t, 404, asApprover, elsewhere, "approve", request, "")
		if code, out := serve(asApprover, "", "POST", "/transfers/"+id+"/receive/approve", map[string]any{"requestId": request}); code != 400 {
			t.Fatalf("without a key: %d %s", code, out)
		}
		if state(t, id) != before || requests(t, id) != "pending_approval" {
			t.Fatalf("a refusal changed: %s", state(t, id))
		}
		decided(t, 200, asApprover, id, "approve", request, "")
	})

	t.Run("cancel and a second count wait for the decision", func(t *testing.T) {
		id := sent(t, 5)
		held(t, id, 4)
		before := state(t, id)
		for _, action := range []struct {
			path, msg string
			body      any
		}{
			{"/cancel", write.MsgCancelWhileWaiting, nil},
			{"/receive", write.MsgReceiveWaiting, count(5)},
			{"/receive", write.MsgReceiveWaiting, map[string]any{}},
		} {
			// Only an admin here: the destination may not take back what the source sent.
			out := want(t, 409, asAdmin, "POST", "/transfers/"+id+action.path, action.body)
			if !strings.Contains(out, action.msg) || state(t, id) != before || requests(t, id) != "pending_approval" {
				t.Fatalf("%s: %s", action.path, out)
			}
		}
		// Without a key too.
		if code, out := serve(asAdmin, "", "POST", "/transfers/"+id+"/cancel", nil); code != 409 || state(t, id) != before {
			t.Fatalf("cancel: %d %s", code, out)
		}
	})

	t.Run("a rejected count can be made again", func(t *testing.T) {
		id := sent(t, 5)
		held(t, id, 4)
		before, v := state(t, id), version(t)
		decided(t, 200, asApprover, id, "reject", pendingID(t, id), "hitung ulang")
		if state(t, id) != before || requests(t, id) != "rejected" || queued(t, id) || version(t) == v {
			t.Fatalf("%s %s", state(t, id), requests(t, id))
		}
		out := want(t, 200, asCounter, "POST", "/transfers/"+id+"/receive", map[string]any{"items": items(5)})
		if strings.Contains(out, "waitingApproval") || !strings.HasPrefix(state(t, id), "completed") {
			t.Fatalf("%s %s", out, state(t, id))
		}
	})

	t.Run("a tablet receipt waits and every resend is answered ok", func(t *testing.T) {
		id, key := sent(t, 10), newKey()
		payload := mint(t, id, key, 7)
		before, v := state(t, id), version(t)
		if r := batch(t, key, payload); !r.WaitingApproval {
			t.Fatalf("the tablet is not told: %+v", r)
		} else {
			wantHeld(t, r)
		}
		// The key is on the transfer, so a server without this wait still knows the receipt.
		if got := str(t, `SELECT coalesce(received_idempotency_key,'') FROM transfers WHERE id=$1`, id); got != key {
			t.Fatal(got)
		}
		if state(t, id) != before || version(t) == v || !queued(t, id) {
			t.Fatalf("%s", state(t, id))
		}
		if strings.Contains(want(t, 200, asCashier, "GET", "/sync/inbound-transfers", nil), id) {
			t.Fatal("a waiting transfer is still offered to the tablet")
		}
		if got := str(t, `SELECT concat_ws('|', requested_by, received_by, received_via, idempotency_key)
			FROM transfer_receive_requests WHERE transfer_id=$1`, id); got != cashA+"|"+adminU+"|pos|"+key {
			t.Fatal(got)
		}
		if r := batch(t, key, payload); !r.WaitingApproval {
			t.Fatalf("a resend is not told: %+v", r)
		}
		// Another receipt of the same transfer is kept for review.
		other := newKey()
		r := batch(t, other, mint(t, id, other, 9))
		if r.Status != "error" || r.Code != "competing_receipt" || !strings.Contains(r.Error, write.MsgReceiveWaiting) ||
			requests(t, id) != "pending_approval" {
			t.Fatalf("%+v", r)
		}
		// Reject, count again, and the first key resent late is still answered ok.
		decided(t, 200, asAdmin, id, "reject", pendingID(t, id), "hitung ulang") // the PIN approver
		if r := batch(t, key, payload); r.Status != "ok" || r.WaitingApproval {
			t.Fatalf("after rejection: %+v", r)
		}
		if state(t, id) != before || requests(t, id) != "rejected" {
			t.Fatalf("after rejection: %s %s", state(t, id), requests(t, id))
		}
		second := newKey()
		wantHeld(t, batch(t, second, mint(t, id, second, 8)))
		wantHeld(t, batch(t, key, payload))
		// Also when it was queued by another account: the first count already reached the server.
		code, out := serve(asCashier, "", "POST", "/sync/batch", map[string]any{"items": []any{map[string]any{
			"type": "transfer_receive", "idempotencyKey": key, "payload": payload,
			"envelope": map[string]any{"v": 1, "outletId": outA, "userId": counter, "deviceId": "trr-dev"}}}})
		if code != 200 || !strings.Contains(out, `"status":"ok"`) {
			t.Fatalf("another account: %d %s", code, out)
		}
		if requests(t, id) != "rejected,pending_approval" {
			t.Fatal(requests(t, id))
		}
		// The person who typed the PIN took part in the receipt, so someone else approves it.
		start, request := stockA(t), pendingID(t, id)
		if out := want(t, 200, asApprover, "GET", "/transfers/"+id, nil); !strings.Contains(out, `"pinApprovedBy":"`+adminU) {
			t.Fatalf("detail: %s", out)
		}
		if code, out := decide(asAdmin, id, "approve", request, ""); code != 409 {
			t.Fatalf("PIN approver approve = %d %s", code, out)
		}
		if state(t, id) != before || requests(t, id) != "rejected,pending_approval" {
			t.Fatalf("a refusal changed: %s %s", state(t, id), requests(t, id))
		}
		decided(t, 200, asApprover, id, "approve", request, "")
		booked := state(t, id)
		for _, k := range []string{key, second} {
			if r := batch(t, k, payload); r.Status != "ok" {
				t.Fatalf("after approval: %+v", r)
			}
		}
		if state(t, id) != booked || stockA(t) != str(t, `SELECT ($1::int+8)::text`, start) {
			t.Fatalf("booked twice: %s", state(t, id))
		}
		// The person whose PIN approved the tablet receipt stays its receiver.
		if got := str(t, `SELECT received_by::text FROM transfers WHERE id=$1`, id); got != adminU {
			t.Fatal(got)
		}
	})

	t.Run("parallel resends make one request and parallel approvals one credit", func(t *testing.T) {
		id, key := sent(t, 10), newKey()
		payload := mint(t, id, key, 6)
		var wg sync.WaitGroup
		results := make([]syncpkg.ItemResult, 2)
		for i := range results {
			wg.Add(1)
			go func() {
				defer wg.Done()
				results[i] = batch(t, key, payload)
			}()
		}
		wg.Wait()
		wantHeld(t, results[0])
		wantHeld(t, results[1])
		if requests(t, id) != "pending_approval" {
			t.Fatal(requests(t, id))
		}
		start, request := stockA(t), pendingID(t, id)
		codes := make([]int, 2)
		for i, tok := range []string{asApprover, asSecond} {
			wg.Add(1)
			go func() {
				defer wg.Done()
				codes[i], _ = decide(tok, id, "approve", request, "")
			}()
		}
		wg.Wait()
		if codes[0]+codes[1] != http.StatusOK+http.StatusConflict || stockA(t) != str(t, `SELECT ($1::int+6)::text`, start) {
			t.Fatalf("approvals %v, stock %s", codes, stockA(t))
		}
	})

	t.Run("a transfer completed by an older server leaves the queue", func(t *testing.T) {
		id := sent(t, 5)
		held(t, id, 4)
		request := pendingID(t, id)
		exec(t, `UPDATE transfers SET status='completed', received_at=now() WHERE id=$1`, id)
		before := state(t, id)
		if queued(t, id) || strings.Contains(want(t, 200, asApprover, "GET", "/transfers/"+id, nil), `"pendingReceive":{`) {
			t.Fatal("still shown as waiting")
		}
		decided(t, 409, asApprover, id, "approve", request, "")
		if state(t, id) != before {
			t.Fatal(state(t, id))
		}
	})

	t.Run("a warehouse destination is decided for the source", func(t *testing.T) {
		exec(t, `INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'M',1000)
			ON CONFLICT (outlet_id,product_id,variant_size) DO UPDATE SET stock=1000`, outB, prod)
		id, err := wr.CreateTransfer(ctx, creator, write.TransferCreate{
			Source: write.TransferLoc{Kind: "outlet", ID: outB}, Dest: write.TransferLoc{Kind: "warehouse", ID: wh},
			Items: []write.TransferItemInput{{ProductID: prod, VariantSize: "M", Qty: 5}},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.SendTransferBy(ctx, id, sender); err != nil {
			t.Fatal(err)
		}
		if err := wr.ReceiveTransfer(ctx, id, write.TransferReceive{
			Items: []write.TransferReceiveItem{{ProductID: prod, VariantSize: "M", ReceivedQty: 4}}, DiscrepancyReason: "selisih",
		}, write.ReceiveMeta{ReceivedBy: counter, ReceivedVia: "backoffice"}); err != nil {
			t.Fatal(err)
		}
		request := pendingID(t, id)
		reject := func(by string) error {
			return wr.WithTx(ctx, func(tx pgx.Tx) error { return wr.RejectTransferReceiveTx(ctx, tx, id, request, by, "salah") })
		}
		if err := reject(mgrC); err == nil {
			t.Fatal("a manager of another outlet decided")
		}
		if err := reject(mgrB); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("a count above the receipt limit is refused and the queue still answers", func(t *testing.T) {
		id, key := sent(t, 5), newKey()
		const huge = 8991234567890 // a scanned barcode in the quantity field
		before := state(t, id)
		want(t, 400, asCounter, "POST", "/transfers/"+id+"/receive", count(huge))
		if r := batch(t, key, mint(t, id, key, huge)); r.Status != "error" || r.Code != "rejected" || r.Retryable == nil || *r.Retryable {
			t.Fatalf("tablet: %+v", r)
		}
		if state(t, id) != before || requests(t, id) != "" {
			t.Fatalf("%s %s", state(t, id), requests(t, id))
		}
		// A stored count too large for the stock columns must not take the whole list down.
		held(t, id, 4)
		exec(t, `UPDATE transfer_receive_requests SET items=jsonb_set(items,'{0,receivedQty}',to_jsonb($2::bigint))
			WHERE transfer_id=$1`, id, int64(huge))
		if !queued(t, id) {
			t.Fatal("not listed")
		}
		decided(t, 200, asApprover, id, "reject", pendingID(t, id), "salah")
	})

	// Stock counts at the destination while a receipt waits.
	countItems := func(size string, actual *int) []write.StockCountItem {
		return []write.StockCountItem{{ProductID: prod, ProductName: "TRR product", VariantSize: size, SKU: "TRR", ActualQty: actual}}
	}
	setStock := func(t *testing.T, qty int) {
		exec(t, `INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'M',$3)
			ON CONFLICT (outlet_id,product_id,variant_size) DO UPDATE SET stock=$3`, outA, prod, qty)
	}
	startCount := func(t *testing.T, size string) string {
		t.Helper()
		id, err := wr.CreateStockCount(ctx, outA, counter, false, write.StockCountCreate{Name: "TRR count", Items: countItems(size, nil)})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.UpdateStockCount(ctx, id, outA, write.StockCountUpdate{Status: "in_progress"}); err != nil {
			t.Fatal(err)
		}
		return id
	}
	saveLine := func(t *testing.T, countID, size string, qty int) {
		t.Helper()
		if err := wr.UpdateStockCountBy(ctx, countID, outA, counter, false, write.StockCountUpdate{Items: countItems(size, &qty)}); err != nil {
			t.Fatal(err)
		}
	}
	finish := func(t *testing.T, countID string) {
		t.Helper()
		approvalOn(t, false)
		defer approvalOn(t, true)
		if err := wr.CompleteStockCountBy(ctx, countID, outA, counter, false, nil); err != nil {
			t.Fatal(err)
		}
	}
	marks := func(t *testing.T, id string) string {
		return str(t, `SELECT coalesce(string_agg(stock_count_id||' '||variant_size||' '||qty||' '||coalesce(resolution,'open'), ','),'')
			FROM stock_count_late_sales WHERE order_id=$1`, id)
	}
	approve := func(t *testing.T, id string) {
		t.Helper()
		decided(t, 200, asApprover, id, "approve", pendingID(t, id), "")
	}

	t.Run("a count made during the wait is marked for a recount", func(t *testing.T) {
		setStock(t, 22)
		id := sent(t, 20)
		held(t, id, 18)
		c := startCount(t, "M")
		saveLine(t, c, "M", 40) // the 18 are on the shelf already
		finish(t, c)
		approve(t, id)
		if got := marks(t, id); stockA(t) != "58" || got != c+" M 18 open" {
			t.Fatalf("stock %s, marks %q", stockA(t), got)
		}
		sc, err := rd.StockCount(ctx, read.Scope{CrossAll: true}, c)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := json.Marshal(sc)
		if !strings.Contains(string(b), `"transferId":"`+id+`"`) || strings.Contains(string(b), `"orderId":"`) {
			t.Fatalf("read: %s", b)
		}
		again, err := wr.RecountLateSales(ctx, c, outA, counter)
		if err != nil {
			t.Fatal(err)
		}
		saveLine(t, again, "M", 40)
		finish(t, again)
		if got := marks(t, id); stockA(t) != "40" || got != c+" M 18 recounted" {
			t.Fatalf("stock %s, marks %q", stockA(t), got)
		}
	})

	t.Run("a count that was not finished at the approval is marked when it completes", func(t *testing.T) {
		setStock(t, 22)
		id := sent(t, 20)
		held(t, id, 18)
		c := startCount(t, "M")
		saveLine(t, c, "M", 40)
		approve(t, id)
		finish(t, c)
		if got := marks(t, id); got != c+" M 18 open" {
			t.Fatalf("saved before: %q", got)
		}
		id = sent(t, 20)
		held(t, id, 18)
		c = startCount(t, "M")
		saveLine(t, c, "M", 90)
		if err := wr.WithTx(ctx, func(tx pgx.Tx) error {
			return wr.SubmitStockCountTx(ctx, tx, c, outA, counter, false, write.CountSubmit{ReasonCode: "other", ReasonText: "uji"})
		}); err != nil {
			t.Fatal(err)
		}
		approve(t, id)
		if err := wr.WithTx(ctx, func(tx pgx.Tx) error { return wr.ApproveStockCountTx(ctx, tx, c, adminU, false, "") }); err != nil {
			t.Fatal(err)
		}
		if got := marks(t, id); got != c+" M 18 open" {
			t.Fatalf("submitted before: %q", got)
		}
	})

	t.Run("a rejected count still says when the bottles were there", func(t *testing.T) {
		// counted hands in 18 of 20, counts the shelf with the bottles on it and rejects that count.
		counted := func(t *testing.T) (string, string) {
			t.Helper()
			setStock(t, 22)
			id := sent(t, 20)
			held(t, id, 18)
			c := startCount(t, "M")
			saveLine(t, c, "M", 40)
			return id, c
		}
		reject := func(t *testing.T, id string) {
			t.Helper()
			decided(t, 200, asApprover, id, "reject", pendingID(t, id), "hitung ulang")
		}
		id, c := counted(t)
		finish(t, c)
		reject(t, id)
		want(t, 200, asCounter, "POST", "/transfers/"+id+"/receive", map[string]any{"items": items(20)})
		if got := marks(t, id); got != c+" M 20 open" {
			t.Fatalf("received in full: %q", got)
		}
		id, c = counted(t)
		finish(t, c)
		reject(t, id)
		held(t, id, 19)
		approve(t, id)
		if got := marks(t, id); got != c+" M 19 open" {
			t.Fatalf("counted again: %q", got)
		}
		id, c = counted(t)
		reject(t, id)
		held(t, id, 19)
		approve(t, id)
		finish(t, c)
		if got := marks(t, id); got != c+" M 19 open" {
			t.Fatalf("stock count finished later: %q", got)
		}
	})

	t.Run("a count that could not have seen the bottles is not marked", func(t *testing.T) {
		setStock(t, 22)
		id := sent(t, 20)
		c := startCount(t, "M")
		saveLine(t, c, "M", 22)
		finish(t, c)
		held(t, id, 18) // counted after the shelf was
		approve(t, id)
		if got := marks(t, id); got != "" {
			t.Fatalf("counted before the receipt: %q", got)
		}
		id = sent(t, 20)
		held(t, id, 18)
		c = startCount(t, "L")
		saveLine(t, c, "L", 3)
		finish(t, c)
		approve(t, id)
		if got := marks(t, id); got != "" {
			t.Fatalf("another size: %q", got)
		}
		id = sent(t, 20)
		held(t, id, 18)
		c = startCount(t, "M")
		approve(t, id)
		saveLine(t, c, "M", 76) // counted with the booked stock as its base
		finish(t, c)
		if got := marks(t, id); got != "" {
			t.Fatalf("counted after the booking: %q", got)
		}
	})

	t.Run("a store return check-in with missing bottles completes", func(t *testing.T) {
		inTx := func(fn func(tx pgx.Tx) error) {
			t.Helper()
			if err := wr.WithTx(context.Background(), fn); err != nil {
				t.Fatal(err)
			}
		}
		exec(t, `INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'M',50)
			ON CONFLICT (outlet_id,product_id,variant_size) DO UPDATE SET stock=50`, outA, prod)
		var id string
		inTx(func(tx pgx.Tx) (err error) {
			id, err = wr.CreateStoreReturnTx(ctx, tx, outA, creator, write.StoreReturnInput{WarehouseID: wh,
				Lines: []write.StoreReturnLineInput{{ProductID: prod, VariantSize: "M", Qty: 3, ReasonCode: "damaged"}}})
			return err
		})
		inTx(func(tx pgx.Tx) error { return wr.SubmitStoreReturnTx(ctx, tx, id, outA, creator) })
		inTx(func(tx pgx.Tx) error { return wr.ApproveStoreReturnTx(ctx, tx, id, approver, "") })
		inTx(func(tx pgx.Tx) error {
			_, err := wr.SendStoreReturnTx(ctx, tx, id, outA, sender, write.StoreReturnCaps{ManageInventory: true})
			return err
		})
		line := str(t, `SELECT id::text FROM store_return_lines WHERE return_id=$1`, id)
		inTx(func(tx pgx.Tx) error {
			return wr.CheckInStoreReturnTx(ctx, tx, id, adminU, write.StoreReturnCheckIn{Note: "kurang",
				Lines: []write.StoreReturnCheckInLine{{LineID: line, GoodQty: 2, MissingQty: 1}}})
		})
		if got := str(t, `SELECT concat_ws('|', t.status, i.received_qty,
			(SELECT count(*) FROM transfer_receive_requests WHERE transfer_id=t.id))
			FROM store_returns r JOIN transfers t ON t.id=r.transfer_id JOIN transfer_items i ON i.transfer_id=t.id
			WHERE r.id=$1`, id); got != "completed|2|0" {
			t.Fatal(got)
		}
	})

	t.Run("a count is warned of the receipts that wait at the place it counts", func(t *testing.T) {
		approvalOn(t, true)
		waiting := func(t *testing.T, tok, query string) int {
			t.Helper()
			var v struct {
				Data struct {
					WaitingReceipts *int `json:"waitingReceipts"`
				} `json:"data"`
			}
			out := want(t, 200, tok, "GET", "/inventory/count-readiness"+query, nil)
			if err := json.Unmarshal([]byte(out), &v); err != nil || v.Data.WaitingReceipts == nil {
				t.Fatalf("readiness: %s %v", out, err)
			}
			return *v.Data.WaitingReceipts
		}
		atWarehouse := "?warehouseId=" + wh
		outlet, warehouse, elsewhere := waiting(t, asApprover, ""), waiting(t, asAdmin, atWarehouse), waiting(t, asC, "")

		id := sent(t, 5)
		held(t, id, 4)
		if got := waiting(t, asApprover, ""); got != outlet+1 {
			t.Fatalf("outlet: %d, want %d", got, outlet+1)
		}
		// The source outlet does not have the bottles, and neither has another place.
		if waiting(t, asB, "") != 0 || waiting(t, asC, "") != elsewhere || waiting(t, asAdmin, atWarehouse) != warehouse {
			t.Fatal("counted at another place")
		}
		// A transfer that is no longer in transit has nothing left to book.
		exec(t, `UPDATE transfers SET status='completed' WHERE id=$1`, id)
		if got := waiting(t, asApprover, ""); got != outlet {
			t.Fatalf("completed elsewhere: %d, want %d", got, outlet)
		}

		toWarehouse, err := wr.CreateTransfer(ctx, creator, write.TransferCreate{
			Source: write.TransferLoc{Kind: "outlet", ID: outB}, Dest: write.TransferLoc{Kind: "warehouse", ID: wh},
			Items: []write.TransferItemInput{{ProductID: prod, VariantSize: "M", Qty: 5}},
		})
		if err != nil {
			t.Fatal(err)
		}
		if err := wr.SendTransferBy(ctx, toWarehouse, sender); err != nil {
			t.Fatal(err)
		}
		if err := wr.ReceiveTransfer(ctx, toWarehouse, write.TransferReceive{
			Items: []write.TransferReceiveItem{{ProductID: prod, VariantSize: "M", ReceivedQty: 4}}, DiscrepancyReason: "selisih",
		}, write.ReceiveMeta{ReceivedBy: counter, ReceivedVia: "backoffice"}); err != nil {
			t.Fatal(err)
		}
		if got := waiting(t, asAdmin, atWarehouse); got != warehouse+1 || waiting(t, asApprover, "") != outlet {
			t.Fatalf("warehouse: %d, want %d", got, warehouse+1)
		}
		decided(t, 200, asAdmin, toWarehouse, "reject", pendingID(t, toWarehouse), "salah")
		if got := waiting(t, asAdmin, atWarehouse); got != warehouse {
			t.Fatalf("after the decision: %d, want %d", got, warehouse)
		}

		countsOnly, err := auth.IssueAccessCov(secret, time.Hour, approver, "manager", outA, []string{"manage_stock_count"}, 0,
			coverage.Coverage{OutletIDs: []string{outA}})
		if err != nil {
			t.Fatal(err)
		}
		want(t, 403, countsOnly, "GET", "/inventory/count-readiness"+atWarehouse, nil)
		want(t, 400, asAdmin, "GET", "/inventory/count-readiness?warehouseId=gudang", nil)
		if waiting(t, countsOnly, "") != outlet {
			t.Fatal("a stock-count manager is warned for the own outlet too")
		}
	})
}
