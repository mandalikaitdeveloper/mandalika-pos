package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/mandalika/pos-backend/internal/config"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/service"
)

// boKeyedWrites covers the optional Idempotency-Key on the remaining backoffice writes:
// points adjust, cash-flow create, discount-code batch and raw material receipt. Run from
// TestOperationReceiptsPostgres. Each: the same key twice is one effect and a
// byte-identical answer, the same key with another body is a 409 that writes nothing,
// and no key behaves as before (a fresh effect each call, same status).
func boKeyedWrites(t *testing.T, ctx context.Context, pool *pgxpool.Pool, h *Handlers, secret []byte, token, outlet, shift string) {
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: secret}))
	router.Post("/cash-flows", h.CreateCashFlow)
	router.Post("/discount-codes/batch", h.CreateDiscountCodeBatch)
	router.Post("/customers/{id}/points/adjust", h.AdjustPoints)
	router.Post("/inventory/ingredient-goods-receipt", h.CreateIngredientLocationGoodsReceipt)
	do := func(path, key, body string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(http.MethodPost, path, strings.NewReader(body))
		r.Header.Set("Authorization", "Bearer "+token)
		if key != "" {
			r.Header.Set("Idempotency-Key", key)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		return w
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	wantCode := func(w *httptest.ResponseRecorder, code int) {
		t.Helper()
		if w.Code != code {
			t.Fatalf("status %d, want %d: %s", w.Code, code, w.Body.String())
		}
	}

	t.Run("points-adjust", func(t *testing.T) {
		var cust string
		if err := pool.QueryRow(ctx, `INSERT INTO customers(name,phone,points) VALUES('BO pts','0800-bo-pts',10) RETURNING id`).Scan(&cust); err != nil {
			t.Fatal(err)
		}
		path := "/customers/" + cust + "/points/adjust"
		rows := func() int {
			return count(`SELECT count(*) FROM point_transactions WHERE customer_id=$1 AND type='adjust'`, cust)
		}
		first := do(path, "bo-pts-1", `{"points":5,"reason":"bonus"}`)
		wantCode(first, 200)
		if !strings.Contains(first.Body.String(), `"balanceAfter":15`) || rows() != 1 {
			t.Fatalf("first: %s rows=%d", first.Body.String(), rows())
		}
		again := do(path, "bo-pts-1", `{"points":5,"reason":"bonus"}`)
		wantCode(again, 200)
		if again.Body.String() != first.Body.String() || rows() != 1 || count(`SELECT points FROM customers WHERE id=$1`, cust) != 15 {
			t.Fatalf("replay: %s rows=%d", again.Body.String(), rows())
		}
		wantCode(do(path, "bo-pts-1", `{"points":6,"reason":"bonus"}`), 409)
		if rows() != 1 {
			t.Fatalf("conflict wrote: rows=%d", rows())
		}
		// No key: unchanged behaviour, a fresh effect per call and the same status codes.
		wantCode(do(path, "", `{"points":5,"reason":"x"}`), 200)
		wantCode(do(path, "", `{"points":5,"reason":"x"}`), 200)
		if rows() != 3 {
			t.Fatalf("unkeyed rows=%d, want 3", rows())
		}
		wantCode(do(path, "", `{"points":0,"reason":"x"}`), 400)
		wantCode(do(path, "bo-pts-bad", `{"points":-9999,"reason":"x"}`), 400)
		wantCode(do("/customers/00000000-0000-4000-8a00-0000000000ff/points/adjust", "bo-pts-404", `{"points":1,"reason":"x"}`), 404)
	})

	t.Run("cash-flow-create", func(t *testing.T) {
		body := `{"shiftId":"` + shift + `","type":"in","amount":1500,"description":"bo keyed"}`
		rows := func() int { return count(`SELECT count(*) FROM cash_flows WHERE description='bo keyed'`) }
		first := do("/cash-flows", "bo-cf-1", body)
		wantCode(first, 201)
		again := do("/cash-flows", "bo-cf-1", body)
		wantCode(again, 201)
		if again.Body.String() != first.Body.String() || rows() != 1 || !strings.Contains(first.Body.String(), `"data":{"id":"`) {
			t.Fatalf("replay: %s vs %s rows=%d", again.Body.String(), first.Body.String(), rows())
		}
		wantCode(do("/cash-flows", "bo-cf-1", strings.Replace(body, "1500", "1600", 1)), 409)
		if rows() != 1 {
			t.Fatalf("conflict wrote: rows=%d", rows())
		}
		u1, u2 := do("/cash-flows", "", body), do("/cash-flows", "", body)
		wantCode(u1, 201)
		wantCode(u2, 201)
		if u1.Body.String() == u2.Body.String() || rows() != 3 {
			t.Fatalf("unkeyed: %s %s rows=%d", u1.Body.String(), u2.Body.String(), rows())
		}
		// Shift ownership is checked before the claim, with the same 400.
		other := `{"shiftId":"00000000-0000-4000-8a00-0000000000fe","type":"in","amount":1,"description":"bo keyed"}`
		wantCode(do("/cash-flows", "bo-cf-other", other), 400)
		wantCode(do("/cash-flows", "", other), 400)
		if rows() != 3 {
			t.Fatalf("foreign shift wrote: rows=%d", rows())
		}
	})

	t.Run("discount-code-batch", func(t *testing.T) {
		body := `{"count":3,"prefix":"BOK","suffixLength":6,"type":"fixed","value":1000,"isActive":true}`
		rows := func() int { return count(`SELECT count(*) FROM discount_codes WHERE code LIKE 'BOK%'`) }
		first := do("/discount-codes/batch", "bo-dc-1", body)
		wantCode(first, 200)
		if rows() != 3 || strings.Count(first.Body.String(), `"code":"BOK`) != 3 {
			t.Fatalf("first: %s rows=%d", first.Body.String(), rows())
		}
		again := do("/discount-codes/batch", "bo-dc-1", body)
		wantCode(again, 200)
		if again.Body.String() != first.Body.String() || rows() != 3 {
			t.Fatalf("replay generated or differs: %s rows=%d", again.Body.String(), rows())
		}
		wantCode(do("/discount-codes/batch", "bo-dc-1", strings.Replace(body, `"count":3`, `"count":4`, 1)), 409)
		if rows() != 3 {
			t.Fatalf("conflict wrote: rows=%d", rows())
		}
		u := do("/discount-codes/batch", "", body)
		wantCode(u, 200)
		if rows() != 6 || strings.Count(u.Body.String(), `"code":"BOK`) != 3 {
			t.Fatalf("unkeyed: %s rows=%d", u.Body.String(), rows())
		}
		wantCode(do("/discount-codes/batch", "bo-dc-bad", strings.Replace(body, `"count":3`, `"count":0`, 1)), 400)
		wantCode(do("/discount-codes/batch", "", strings.Replace(body, `"count":3`, `"count":0`, 1)), 400)
	})

	t.Run("ingredient-goods-receipt", func(t *testing.T) {
		insert := func(sql string, args ...any) (id string) {
			t.Helper()
			if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
				t.Fatal(err)
			}
			return id
		}
		warehouse := func(name string) string {
			return insert(`INSERT INTO warehouses(name) VALUES($1) RETURNING id`, name)
		}
		wh1, wh2 := warehouse("BO gudang 1"), warehouse("BO gudang 2")
		ing := insert(`INSERT INTO ingredients(name,unit) VALUES('BO bahan','ml') RETURNING id`)
		at := func(kind, id string) string {
			return "/inventory/ingredient-goods-receipt?kind=" + kind + "&id=" + id
		}
		body := `{"supplier":"BO pemasok","items":[{"ingredientId":"` + ing + `","qty":2,"unitCost":100}]}`
		receipts := func() int {
			return count(`SELECT count(*) FROM ingredient_goods_receipts WHERE supplier='BO pemasok'`)
		}
		items := func() int {
			return count(`SELECT count(*) FROM ingredient_goods_receipt_items WHERE ingredient_id=$1`, ing)
		}
		inWarehouse := func() int {
			return count(`SELECT COALESCE(sum(qty),0)::int FROM ingredient_warehouse_stock WHERE ingredient_id=$1`, ing)
		}
		inOutlet := func() int {
			return count(`SELECT COALESCE(sum(qty),0)::int FROM ingredient_outlet_stock WHERE ingredient_id=$1`, ing)
		}
		state := func() [4]int { return [4]int{receipts(), items(), inWarehouse(), inOutlet()} }
		wantState := func(want [4]int, why string) {
			t.Helper()
			if got := state(); got != want {
				t.Fatalf("%s: receipts/items/warehouse/outlet = %v, want %v", why, got, want)
			}
		}

		// The same key twice books one receipt, at a warehouse and at an outlet.
		for _, c := range []struct {
			kind, id, key string
			want          [4]int
		}{
			{"warehouse", wh1, "bo-igr-w", [4]int{1, 1, 2, 0}},
			{"outlet", outlet, "bo-igr-o", [4]int{2, 2, 2, 2}},
		} {
			first := do(at(c.kind, c.id), c.key, body)
			wantCode(first, 201)
			again := do(at(c.kind, c.id), c.key, body)
			wantCode(again, 201)
			if again.Body.String() != first.Body.String() || !strings.Contains(first.Body.String(), `"data":{"id":"`) {
				t.Fatalf("%s replay: %s vs %s", c.kind, again.Body.String(), first.Body.String())
			}
			wantState(c.want, c.kind+" same key twice")
		}

		// The key belongs to one request: other quantity, other warehouse, other kind.
		wantCode(do(at("warehouse", wh1), "bo-igr-w", strings.Replace(body, `"qty":2`, `"qty":3`, 1)), 409)
		wantCode(do(at("warehouse", wh2), "bo-igr-w", body), 409)
		wantCode(do(at("warehouse", wh1), "bo-igr-o", body), 409)
		// A warehouse that shares the outlet's id: only the kind tells the two requests apart.
		insert(`INSERT INTO warehouses(id,name) VALUES($1,'BO gudang kembar') RETURNING id`, outlet)
		wantCode(do(at("warehouse", outlet), "bo-igr-o", body), 409)
		wantState([4]int{2, 2, 2, 2}, "conflicts")

		// The receipt is written in the key's transaction: when that transaction does not commit, nothing is saved.
		before := h.receipts
		h.receipts = func(ctx context.Context, _ service.ReceiptClaim, effect service.ReceiptEffect) (json.RawMessage, bool, error) {
			tx, err := pool.Begin(ctx)
			if err != nil {
				return nil, false, err
			}
			defer tx.Rollback(ctx)
			if _, err := effect(tx); err != nil {
				return nil, false, err
			}
			return nil, false, errors.New("commit lost")
		}
		cut := do(at("warehouse", wh1), "bo-igr-cut", body)
		h.receipts = before
		if !strings.Contains(cut.Body.String(), "commit lost") {
			t.Fatalf("receipt did not run through the key's transaction: %d %s", cut.Code, cut.Body.String())
		}
		wantState([4]int{2, 2, 2, 2}, "key transaction rolled back")

		var wg sync.WaitGroup
		var parallel [2]*httptest.ResponseRecorder
		for i := range parallel {
			wg.Add(1)
			go func() {
				defer wg.Done()
				r := httptest.NewRequest(http.MethodPost, at("warehouse", wh1), strings.NewReader(body))
				r.Header.Set("Authorization", "Bearer "+token)
				r.Header.Set("Idempotency-Key", "bo-igr-par")
				w := httptest.NewRecorder()
				router.ServeHTTP(w, r)
				parallel[i] = w
			}()
		}
		wg.Wait()
		wantCode(parallel[0], 201)
		wantCode(parallel[1], 201)
		if parallel[0].Body.String() != parallel[1].Body.String() {
			t.Fatalf("parallel: %s vs %s", parallel[0].Body.String(), parallel[1].Body.String())
		}
		wantState([4]int{3, 3, 4, 2}, "parallel sends")

		// A refused entry leaves the key free for the corrected one.
		wantCode(do(at("warehouse", wh1), "bo-igr-fix", strings.Replace(body, `"qty":2`, `"qty":0`, 1)), 400)
		wantCode(do(at("warehouse", wh1), "bo-igr-fix", body), 201)
		wantState([4]int{4, 4, 6, 2}, "corrected entry")

		// An unknown raw material in the second line saves nothing, not even the key.
		half := strings.Replace(body, `}]}`, `},{"ingredientId":"00000000-0000-4000-8a00-0000000000fd","qty":1,"unitCost":1}]}`, 1)
		wantCode(do(at("warehouse", wh1), "bo-igr-half", half), 400)
		wantState([4]int{4, 4, 6, 2}, "unknown raw material")
		if n := count(`SELECT count(*) FROM operation_receipts WHERE idempotency_key='bo-igr-half'`); n != 0 {
			t.Fatalf("failed receipt left %d key rows", n)
		}

		// No key: every call is a new receipt and the answer keeps its shape.
		u1, u2 := do(at("warehouse", wh1), "", body), do(at("warehouse", wh1), "", body)
		wantCode(u1, 201)
		wantCode(u2, 201)
		var one, two struct {
			Data struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if json.Unmarshal(u1.Body.Bytes(), &one) != nil || json.Unmarshal(u2.Body.Bytes(), &two) != nil ||
			one.Data.ID == "" || one.Data.ID == two.Data.ID {
			t.Fatalf("unkeyed: %s %s", u1.Body.String(), u2.Body.String())
		}
		wantState([4]int{6, 6, 10, 2}, "no key")
	})
}
