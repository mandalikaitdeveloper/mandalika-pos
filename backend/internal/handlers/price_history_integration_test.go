package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/oapi-codegen/nullable"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/db"
	"github.com/mandalika/pos-backend/internal/integration/erp"
	mw "github.com/mandalika/pos-backend/internal/middleware"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/service"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// Every price that ends is kept, whoever changes it: one row per general price (g) or outlet price (A, B, C), and
// "-" for an outlet that had no price of its own until then (opt-in fresh synthetic cluster, port 26522, prefix PH).
func TestPriceHistoryPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "PH", 26522)
	const (
		outletA = "00000000-0000-4000-9e00-000000000001"
		outletB = "00000000-0000-4000-9e00-000000000002"
		outletC = "00000000-0000-4000-9e00-000000000003"
		admin   = "00000000-0000-4000-9e00-000000000011"
	)
	wr := write.New(pool)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("%v: %s", err, q)
		}
	}
	str := func(q string, args ...any) (v string) {
		t.Helper()
		if err := pool.QueryRow(ctx, q, args...).Scan(&v); err != nil {
			t.Fatalf("%v: %s", err, q)
		}
		return v
	}
	dbNow := func() (v time.Time) {
		t.Helper()
		if err := pool.QueryRow(ctx, `SELECT clock_timestamp()`).Scan(&v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	// added runs fn and compares the rows it wrote, in any order, each as "size|who|price". Every row must carry
	// the database time of the change.
	added := func(name string, fn func(), want ...string) {
		t.Helper()
		mark := str(`SELECT COALESCE(max(id),0)::text FROM price_history`)
		before := dbNow()
		fn()
		after := dbNow()
		var got []string
		rows, err := pool.Query(ctx, `
			SELECT variant_size || '|' || CASE outlet_id::text WHEN $2 THEN 'A' WHEN $3 THEN 'B' WHEN $4 THEN 'C' ELSE 'g' END
			       || '|' || COALESCE(price::text, '-'), valid_until
			  FROM price_history WHERE id > $1::bigint ORDER BY id`, mark, outletA, outletB, outletC)
		if err != nil {
			t.Fatal(err)
		}
		var row string
		var until time.Time
		if _, err := pgx.ForEachRow(rows, []any{&row, &until}, func() error {
			if until.Before(before) || until.After(after) {
				t.Errorf("%s: %s valid until %s, changed between %s and %s", name, row, until, before, after)
			}
			got = append(got, row)
			return nil
		}); err != nil {
			t.Fatal(err)
		}
		slices.Sort(got)
		slices.Sort(want)
		if !slices.Equal(got, want) {
			t.Errorf("%s: history = [%s], want [%s]", name, strings.Join(got, ", "), strings.Join(want, ", "))
		}
	}

	exec(`INSERT INTO outlets(id,name) VALUES($1,'PH outlet A'),($2,'PH outlet B')`, outletA, outletB)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role) VALUES($1,'ph@example.invalid','x','PH admin','admin')`, admin)

	var productID, small, large string
	product := func(variants ...write.Variant) write.Product {
		return write.Product{Name: "PH Melati", Brand: "PH", Sellable: true, IsActive: true, Variants: variants}
	}
	variant := func(id, size string, price float64, sku string) write.Variant {
		return write.Variant{ID: id, Size: size, Price: price, SKU: sku}
	}
	save := func(variants ...write.Variant) func() {
		return func() {
			t.Helper()
			if err := wr.UpdateProduct(ctx, productID, product(variants...)); err != nil {
				t.Fatal(err)
			}
		}
	}
	// outletPrices is the product form's matrix: a nil price clears the outlet's own price.
	outletPrices := func(outlet, size string, price *float64) api.OutletConfigItemInput {
		it := api.OutletConfigItemInput{Available: true, VariantSize: size, Price: nullable.NewNullNullable[float64]()}
		if err := it.OutletId.UnmarshalText([]byte(outlet)); err != nil {
			t.Fatal(err)
		}
		if price != nil {
			it.Price = nullable.NewNullableWithValue(*price)
		}
		return it
	}
	configure := func(items ...api.OutletConfigItemInput) func() {
		return func() {
			t.Helper()
			if err := wr.SetProductOutletConfig(ctx, productID, items, true); err != nil {
				t.Fatal(err)
			}
		}
	}
	csvImport := func(row, key string) func() {
		return func() {
			t.Helper()
			req := write.ImportRequest{Kind: "products", DryRun: true, UserID: admin,
				CSV: "Nama,Brand,Kategori,Deskripsi,Ukuran,Harga,SKU,Barcode,Jual,Aktif,Unggulan\n" + row + "\n"}
			preview, err := wr.RunImport(ctx, req)
			if err != nil || preview.Report.HasErrors() {
				t.Fatalf("preview: %v %+v", err, preview.Report)
			}
			req.DryRun, req.Key, req.FileSHA256, req.Expected = false, key, preview.Report.FileSHA256, &preview.Report.Summary
			res, err := wr.RunImport(ctx, req)
			if err != nil || res.Report.RunID == "" {
				t.Fatalf("commit: %v %+v", err, res)
			}
		}
	}
	price := func(v float64) *float64 { return &v }

	added("new product", func() {
		var err error
		if productID, err = wr.CreateProduct(ctx, "", product(
			variant("", "50ml", 100000, "PH-50"), variant("", "100ml", 180000, "PH-100"))); err != nil {
			t.Fatal(err)
		}
	})
	small = str(`SELECT id::text FROM product_variants WHERE sku='PH-50'`)
	large = str(`SELECT id::text FROM product_variants WHERE sku='PH-100'`)
	both := func(size string, p float64) []write.Variant {
		return []write.Variant{variant(small, size, p, "PH-50"), variant(large, "100ml", 180000, "PH-100")}
	}

	added("outlet price set", configure(outletPrices(outletA, "50ml", price(90000)), outletPrices(outletA, "100ml", nil)),
		"50ml|A|-")
	added("outlet price saved again unchanged", configure(outletPrices(outletA, "50ml", price(90000))))
	added("outlet price changed", configure(outletPrices(outletA, "50ml", price(95000))), "50ml|A|90000.00")
	added("outlet price removed", configure(outletPrices(outletA, "50ml", nil)), "50ml|A|95000.00")

	added("product form price", save(both("50ml", 110000)...), "50ml|g|100000.00")
	added("product saved without a price change", save(both("50ml", 110000)...))
	added("import price", csvImport("PH Melati,PH,,,50ml,120000,PH-50,,,,", "ph-1"), "50ml|g|110000.00")
	added("import with the same price", csvImport("PH Melati,PH,,,50ml,120000,PH-50,,,,", "ph-2"))

	configure(outletPrices(outletA, "50ml", price(95000)))()
	added("product form renames a size and changes its price", save(both("55ml", 130000)...),
		"50ml|g|120000.00", "50ml|A|95000.00")
	added("import renames a size and changes its price", csvImport("PH Melati,PH,,,60ml,135000,PH-50,,,,", "ph-3"),
		"55ml|g|130000.00", "55ml|A|95000.00")

	// One transaction: the size gets another name and other prices. The rows name the old size with the old prices.
	added("rename and both prices in one transaction", func() {
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		// The price ends when it is changed, not when the transaction started.
		last := str(`SELECT COALESCE(max(id),0)::text FROM price_history`)
		var started time.Time
		if err := tx.QueryRow(ctx, `SELECT clock_timestamp() FROM pg_sleep(0.02)`).Scan(&started); err != nil {
			t.Fatal(err)
		}
		if _, err := tx.Exec(ctx, `SELECT pg_sleep(0.02)`); err != nil {
			t.Fatal(err)
		}
		for _, q := range []string{
			`UPDATE product_variants SET size='65ml', price=140000 WHERE product_id=$1 AND size='60ml'`,
			`UPDATE outlet_variant_price SET variant_size='65ml', price=96000 WHERE product_id=$1 AND variant_size='60ml'`,
		} {
			if _, err := tx.Exec(ctx, q, productID); err != nil {
				t.Fatal(err)
			}
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		erWant(t, "rows that ended before the change", str(`SELECT count(*)::text FROM price_history
			WHERE id > $1::bigint AND valid_until < $2`, last, started), "0")
	}, "60ml|g|135000.00", "60ml|A|95000.00")
	if got := str(`SELECT string_agg(DISTINCT variant_id::text, ',') FROM price_history
		WHERE product_id=$1 AND outlet_id IS NULL`, productID); got != small {
		t.Errorf("general rows name variant %s, want %s", got, small)
	}

	added("rolled back price change", func() {
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		for _, q := range []string{
			`UPDATE product_variants SET price=1 WHERE product_id=$1`,
			`UPDATE outlet_variant_price SET price=1 WHERE product_id=$1`,
		} {
			if _, err := tx.Exec(ctx, q, productID); err != nil {
				t.Fatal(err)
			}
		}
	})

	added("variant removed", save(variant(large, "100ml", 180000, "PH-100")), "65ml|g|140000.00", "65ml|A|96000.00")

	configure(outletPrices(outletA, "100ml", price(170000)), outletPrices(outletB, "100ml", price(175000)))()
	added("product deleted", func() {
		if err := wr.DeleteProduct(ctx, productID); err != nil {
			t.Fatal(err)
		}
	}, "100ml|g|180000.00", "100ml|A|170000.00", "100ml|B|175000.00")

	// An outlet takes its prices with it.
	exec(`INSERT INTO outlets(id,name) VALUES($1,'PH outlet C')`, outletC)
	var other string
	var err error
	if other, err = wr.CreateProduct(ctx, "", write.Product{Name: "PH Kenanga", Brand: "PH", IsActive: true,
		Variants: []write.Variant{variant("", "30ml", 50000, "PH-30")}}); err != nil {
		t.Fatal(err)
	}
	// A size that only gets another name ends its price too: the old name has no price any more.
	added("product form renames a size at the same price", func() {
		v := str(`SELECT id::text FROM product_variants WHERE sku='PH-30'`)
		if err := wr.UpdateProduct(ctx, other, write.Product{Name: "PH Kenanga", Brand: "PH", IsActive: true,
			Variants: []write.Variant{variant(v, "35ml", 50000, "PH-30")}}); err != nil {
			t.Fatal(err)
		}
	}, "30ml|g|50000.00")
	added("a statement that writes only the size", func() {
		exec(`UPDATE product_variants SET size='30ml' WHERE sku='PH-30'`)
	}, "35ml|g|50000.00")
	// A name that a variant had before: a sale of then can still name it, so the outlet's row says that it had no
	// price of its own under that name. The rows above rename to a new name, which needs no such row.
	exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,'30ml',48000)`, outletB, other)
	added("a rename to a name used before", func() {
		exec(`UPDATE product_variants SET size='35ml' WHERE sku='PH-30'`)
		exec(`UPDATE outlet_variant_price SET variant_size='35ml' WHERE product_id=$1`, other)
	}, "30ml|g|50000.00", "30ml|B|48000.00", "35ml|B|-")
	exec(`DELETE FROM outlet_variant_price WHERE product_id=$1`, other)
	exec(`UPDATE product_variants SET size='30ml' WHERE sku='PH-30'`)
	exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,'30ml',45000)`, outletC, other)
	exec(`DELETE FROM outlet_variant_stock WHERE outlet_id=$1`, outletC)
	added("outlet deleted", func() { exec(`DELETE FROM outlets WHERE id=$1`, outletC) }, "30ml|C|45000.00")

	// A row is about one variant's general price or one outlet's price, and only an outlet can be without one.
	for name, values := range map[string]string{
		"variant and outlet":      `gen_random_uuid(), gen_random_uuid(), 1`,
		"no variant, no outlet":   `NULL, NULL, 1`,
		"variant without a price": `gen_random_uuid(), NULL, NULL`,
	} {
		_, err := pool.Exec(ctx, `INSERT INTO price_history (product_id, variant_size, variant_id, outlet_id, price)
			VALUES (gen_random_uuid(), '30ml', `+values+`)`)
		if err == nil || !strings.Contains(err.Error(), "SQLSTATE 23514") {
			t.Errorf("%s: err = %v, want a check violation", name, err)
		}
	}
	if got := str(`SELECT pg_get_expr(indpred, indrelid) FROM pg_index
		WHERE indexrelid='idx_orders_marks_open'::regclass`); !strings.Contains(got, "'cancelled'") {
		t.Errorf("open marks index holds cancelled sales: %s", got)
	}

	// Every sale that is judged by an earlier price looks it up by item.
	if got := str(`SELECT COALESCE(pg_get_indexdef(to_regclass('idx_price_history_item')), '-')`); !strings.Contains(got, "(product_id, variant_size, valid_until)") {
		t.Errorf("price history index = %s", got)
	}

	// The ERP pull adds items at Rp0 and never changes a price. Last: its setup empties the catalogue.
	e := newErEnv(t, ctx, pool, 0)
	e.fg("ph30", "PH-ERP-1", "PH Cempaka 30ml", "EDP", 30, "ACTIVE", "")
	added("ERP pull adds an item", func() { e.mustComplete(erp.ModeFull) })
	added("first price of an ERP item", func() {
		exec(`UPDATE product_variants SET price=50000 WHERE erp_slug='ph30'`)
	}, "30ml EDP|g|0.00")
	e.clock.Advance(time.Hour)
	e.fg("ph30", "PH-ERP-2", "PH Cempaka 30ml", "EDP", 30, "ACTIVE", "")
	added("ERP pull changes only the SKU", func() { e.mustComplete(erp.ModeFull) })
	erWant(t, "sku after the pull", str(`SELECT sku FROM product_variants WHERE erp_slug='ph30'`), "PH-ERP-2")

	t.Run("a closed check cannot be changed", func(t *testing.T) {
		const order = "00000000-0000-4000-9e00-000000000041"
		exec := func(q string, args ...any) error {
			_, err := pool.Exec(ctx, q, args...)
			return err
		}
		must := func(q string, args ...any) {
			t.Helper()
			if err := exec(q, args...); err != nil {
				t.Fatalf("%v: %s", err, q)
			}
		}
		refused := func(want, q string) {
			t.Helper()
			if err := exec(q, order); err == nil || !strings.Contains(err.Error(), want) {
				t.Errorf("%s: err = %v, want %q", q, err, want)
			}
		}
		must(`INSERT INTO outlets(id,name) VALUES($1,'PH outlet A')`, outletA)
		must(`INSERT INTO orders(id,order_uuid,order_number,idempotency_key,outlet_id,cashier_id,cashier_name,subtotal,total,
			payment_method,status,price_warning_reason) VALUES($1,$1,'PH-1','PH-1',$2,$3,'PH',1,1,'cash','completed','list_price_differs')`,
			order, outletA, admin)
		// A check names who and why.
		for _, set := range []string{
			`marks_checked_at=now(), marks_check_note='ok'`,
			`marks_checked_at=now(), marks_checked_by=cashier_id`,
			`marks_checked_at=now(), marks_checked_by=cashier_id, marks_check_note='  '`,
		} {
			refused("orders_marks_check", `UPDATE orders SET `+set+` WHERE id=$1`)
		}
		must(`UPDATE orders SET marks_checked_at=now(), marks_checked_by=cashier_id, marks_checked_by_name='PH',
			marks_check_note='checked' WHERE id=$1`, order)
		for _, set := range []string{
			`marks_checked_at=NULL`, `marks_checked_by=gen_random_uuid()`, `marks_checked_by_name='other'`,
			`marks_check_note='other'`, `price_warning_reason=NULL`, `gift_warning_reason='gift_no_reason'`,
		} {
			refused("cannot be changed", `UPDATE orders SET `+set+` WHERE id=$1`)
		}
		// The rest of the sale still changes: it can be refunded or cancelled.
		must(`UPDATE orders SET status='refunded', refunded_at=now() WHERE id=$1`, order)
		must(`UPDATE orders SET status='cancelled' WHERE id=$1`, order)
	})

	t.Run("a sale is compared with the price of its time", func(t *testing.T) { salesAtTheirTime(t, pool, ctx) })

	// The old server keeps selling while the new one migrates. A sale writes the order before its lines.
	t.Run("the migration waits for a sale that is being saved", func(t *testing.T) {
		exec := func(q string, args ...any) {
			t.Helper()
			if _, err := pool.Exec(ctx, q, args...); err != nil {
				t.Fatalf("%v: %s", err, q)
			}
		}
		// Back to the schema before 0137.
		exec(`DROP TABLE price_history;
			DROP FUNCTION keep_variant_price, keep_outlet_price, forbid_marks_check_change CASCADE;
			DROP INDEX idx_orders_marks_open, idx_orders_marked;
			ALTER TABLE order_items DROP COLUMN mark_reason, DROP COLUMN gift_list_price, DROP COLUMN old_price_until;
			ALTER TABLE orders DROP COLUMN marks_checked_at, DROP COLUMN marks_checked_by,
				DROP COLUMN marks_checked_by_name, DROP COLUMN marks_check_note;
			DELETE FROM schema_migrations WHERE name='0137_sale_mark_check.sql'`)
		// A long read of the sales: the migration gives up soon, as every sale would queue up behind its wait.
		reader, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer reader.Rollback(ctx)
		if _, err := reader.Exec(ctx, `SELECT count(*) FROM orders`); err != nil {
			t.Fatal(err)
		}
		bounded, stop := context.WithTimeout(ctx, 20*time.Second)
		defer stop()
		if err := (&db.DB{Pool: pool}).Migrate(bounded); err == nil || !strings.Contains(err.Error(), "SQLSTATE 55P03") {
			t.Fatalf("migration next to a long read: err = %v, want a lock timeout", err)
		}
		if err := reader.Rollback(ctx); err != nil {
			t.Fatal(err)
		}
		const order = "00000000-0000-4000-9e00-000000000042"
		sale, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer sale.Rollback(ctx)
		if _, err := sale.Exec(ctx, `INSERT INTO orders(id,order_uuid,order_number,idempotency_key,outlet_id,cashier_id,cashier_name,
			subtotal,total,payment_method,status) VALUES($1,$1,'PH-2','PH-2',$2,$3,'PH',1,1,'cash','completed')`,
			order, outletA, admin); err != nil {
			t.Fatal(err)
		}
		migrated := make(chan error, 1)
		go func() { migrated <- (&db.DB{Pool: pool}).Migrate(ctx) }()
		for deadline := time.Now().Add(4 * time.Second); str(`SELECT count(*)::text FROM pg_locks
			WHERE NOT granted AND relation='orders'::regclass`) == "0"; time.Sleep(10 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal("the migration never waited for the sale")
			}
		}
		_, err = sale.Exec(ctx, `INSERT INTO order_items(order_id,product_id,product_name,variant_size,price,quantity,subtotal)
			VALUES($1,gen_random_uuid(),'PH','30ml',1,1,1)`, order)
		if err == nil {
			err = sale.Commit(ctx)
		}
		if err != nil {
			t.Errorf("sale: %v", err)
			_ = sale.Rollback(ctx)
		}
		if err := <-migrated; err != nil {
			t.Errorf("migration: %v", err)
		}
	})
}

// salesAtTheirTime sells items whose price changed since. A tablet sale with a signed contact and an offline
// time is compared with the prices of that time; without the proof only today's prices are valid, and a price
// that has ended marks the sale as an older one.
func salesAtTheirTime(t *testing.T, pool *pgxpool.Pool, ctx context.Context) {
	const (
		outlet  = "00000000-0000-4000-9e01-000000000001"
		cashier = "00000000-0000-4000-9e01-000000000011"
		device  = "00000000-0000-4000-9e01-0000000000d1"
		size    = "50ml"
	)
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, q, args...); err != nil {
			t.Fatalf("%v: %s", err, q)
		}
	}
	str := func(q string, args ...any) (v string) {
		t.Helper()
		if err := pool.QueryRow(ctx, q, args...).Scan(&v); err != nil {
			t.Fatalf("%v: %s", err, q)
		}
		return v
	}
	exec(`INSERT INTO outlets(id,name) VALUES($1,'PH sales outlet')`, outlet)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role,outlet_id)
	      VALUES($1,'ph-sales@example.invalid','x','PH cashier','cashier',$2)`, cashier, outlet)

	rd, wr, svc := read.New(pool), write.New(pool), service.NewOrderService(pool)
	key := []byte("PH-INTEGRATION-SYNTHETIC-KEY")
	eng := syncpkg.New(pool, rd, svc, wr)
	eng.ContactKey = syncpkg.DeriveContactKey(key)
	h := New(rd, nil, auth.NewStore(pool), wr, svc, eng, nil)
	tok, err := auth.IssueAccess(key, time.Hour, cashier, "cashier", outlet, []string{"create_order", "void_any"})
	if err != nil {
		t.Fatal(err)
	}
	router := chi.NewRouter()
	router.Use(mw.RequireAuth(&config.Config{AccessSecret: key}))
	router.Post("/sync/batch", h.SyncBatch)
	router.Post("/orders", h.CreateOrder)
	router.Post("/orders/{id}/void", h.VoidOrder)
	call := func(path, idem string, body any) (int, map[string]any, string) {
		t.Helper()
		raw, err := json.Marshal(body)
		if err != nil {
			t.Fatal(err)
		}
		r := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(raw))
		r.Header.Set("Authorization", "Bearer "+tok)
		r.Header.Set("Content-Type", "application/json")
		if idem != "" {
			r.Header.Set("Idempotency-Key", idem)
		}
		w := httptest.NewRecorder()
		router.ServeHTTP(w, r)
		var out map[string]any
		_ = json.Unmarshal(w.Body.Bytes(), &out)
		return w.Code, out, w.Body.String()
	}

	var seq atomic.Int64
	newID := func() string { return fmt.Sprintf("00000000-0000-4000-9e01-a%011d", seq.Add(1)) }
	// item is a new product with one size at a general price.
	item := func(price int) string {
		t.Helper()
		id := newID()
		exec(`INSERT INTO products(id,name) VALUES($1,$2)`, id, "PH "+id)
		exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
		      VALUES($1,$2,$3,0,$4,$4,'OTHER')`, id, size, price, "ph-sale-"+id)
		exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,$3,100)`, outlet, id, size)
		return id
	}
	setPrice := func(id string, price int) {
		exec(`UPDATE product_variants SET price=$2 WHERE product_id=$1`, id, price)
	}
	setOutletPrice := func(id string, price int) {
		exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,$3,$4)
		      ON CONFLICT (outlet_id,product_id,variant_size) DO UPDATE SET price=EXCLUDED.price`, outlet, id, size, price)
	}
	// ago moves the prices of the item that ended just now back in time.
	ago := func(id string, d time.Duration) {
		exec(`UPDATE price_history SET valid_until = now() - make_interval(secs => $2)
		       WHERE product_id=$1 AND valid_until > now() - interval '1 minute'`, id, d.Seconds())
	}
	line := func(id string, price float64, qty int) map[string]any {
		return map[string]any{"productId": id, "productName": "PH", "variantSize": size,
			"price": price, "quantity": qty, "subtotal": price * float64(qty)}
	}
	sale := func(lines ...map[string]any) map[string]any {
		total := 0.0
		for _, l := range lines {
			total += l["subtotal"].(float64)
		}
		return map[string]any{"orderUuid": newID(), "deviceId": device, "paymentMethod": "cash", "amountPaid": total, "items": lines}
	}
	// provenAt is a tablet item sold a minute after a contact the server signed that long ago; 0 = without
	// a contact, which proves nothing.
	batchItem := func(p map[string]any, provenAt time.Duration) map[string]any {
		env := map[string]any{"v": 1, "outletId": outlet, "userId": cashier, "deviceId": device,
			"capturedAt": time.Now().UTC().Format(time.RFC3339Nano), "offlineMs": time.Minute.Milliseconds()}
		if provenAt > 0 {
			env["contact"] = syncpkg.SignContact(eng.ContactKey, device, time.Now().Add(-provenAt))
		}
		return map[string]any{"type": "order", "idempotencyKey": device + ":" + p["orderUuid"].(string), "payload": p, "envelope": env}
	}
	send := func(t *testing.T, it map[string]any) {
		t.Helper()
		code, out, raw := call("/sync/batch", "", map[string]any{"items": []any{it}})
		if code != http.StatusOK {
			t.Fatalf("batch %d %s", code, raw)
		}
		if res := out["data"].(map[string]any)["results"].([]any)[0].(map[string]any); res["status"] != "ok" {
			t.Fatalf("result = %v", res)
		}
	}
	orderID := func(p map[string]any) string {
		t.Helper()
		return str(`SELECT id::text FROM orders WHERE order_uuid=$1`, p["orderUuid"].(string))
	}
	sold := func(t *testing.T, provenAt time.Duration, p map[string]any) string {
		t.Helper()
		send(t, batchItem(p, provenAt))
		return orderID(p)
	}
	direct := func(t *testing.T, p map[string]any) string {
		t.Helper()
		if code, _, raw := call("/orders", "ph-"+newID(), p); code != http.StatusCreated {
			t.Fatalf("direct sale: %d %s", code, raw)
		}
		return orderID(p)
	}
	// check reads the price and gift reasons of a sale and, per line, mark/list price/gift list price/older
	// price. "ended" says that old_price_until is the end of a price of that product.
	check := func(t *testing.T, id, want string) {
		t.Helper()
		got := str(`SELECT concat_ws('|', COALESCE(price_warning_reason,'-'), COALESCE(gift_warning_reason,'-')) FROM orders WHERE id=$1`, id) +
			" " + str(`SELECT string_agg(concat_ws('/', COALESCE(mark_reason,'-'), COALESCE(list_price::text,'-'), COALESCE(gift_list_price::text,'-'),
				CASE WHEN old_price_until IS NULL THEN '-' WHEN EXISTS (SELECT 1 FROM price_history h
				     WHERE h.product_id=i.product_id AND h.valid_until=i.old_price_until) THEN 'ended' ELSE 'other' END), ' ' ORDER BY line_no)
			FROM order_items i WHERE order_id=$1`, id)
		if got != want {
			t.Errorf("sale = %s, want %s", got, want)
		}
	}
	const unmarked = "-|- -/-/-/-"
	// claimed is a sale whose tablet says it was made an hour ago. Without a signed contact that proves
	// nothing.
	claimed := func(p map[string]any) map[string]any {
		p["clientCreatedAt"] = time.Now().Add(-time.Hour).UTC().Format(time.RFC3339Nano)
		return p
	}
	grant := func(id string) string {
		return str(`SELECT count(*)::text||'/'||COALESCE(sum(full_price),0)::text||'/'||COALESCE(sum(reward_price),0)::text
			FROM promo_reward_grants WHERE order_id=$1`, id)
	}
	const (
		proven  = time.Hour // the contact; the sale is a minute later
		noProof = time.Duration(0)
	)

	t.Run("sold before the price rose", func(t *testing.T) {
		id := item(100000)
		p := sale(line(id, 100000, 1))
		setPrice(id, 120000)
		check(t, sold(t, proven, p), unmarked)
		// An outlet's own price is compared the same way.
		id = item(100000)
		setOutletPrice(id, 90000)
		ago(id, 2*time.Hour)
		setOutletPrice(id, 95000)
		check(t, sold(t, proven, sale(line(id, 90000, 1))), unmarked)
	})

	t.Run("sold at the old price after the change", func(t *testing.T) {
		id := item(80000)
		setPrice(id, 90000)
		ago(id, 3*time.Hour)
		setPrice(id, 100000)
		ago(id, 2*time.Hour)
		for _, c := range []struct {
			price float64
			hours int
		}{{90000, 2}, {80000, 3}} {
			sale := sold(t, proven, sale(line(id, c.price, 1)))
			check(t, sale, "older_list_price|- older_list_price/100000.00/-/ended")
			if got := str(`SELECT COALESCE((round(extract(epoch FROM created_at - old_price_until)/3600))::int::text, '-') FROM order_items i
				JOIN orders o ON o.id=i.order_id WHERE o.id=$1`, sale); got != fmt.Sprint(c.hours) {
				t.Errorf("price %v: ended %s hours before the sale arrived, want %d", c.price, got, c.hours)
			}
		}
		// Two lines of one item.
		check(t, sold(t, proven, sale(line(id, 90000, 1), line(id, 85000, 1))),
			"list_price_differs,older_list_price|- older_list_price/100000.00/-/ended list_price_differs/100000.00/-/-")
	})

	t.Run("without proof the old price is an older one", func(t *testing.T) {
		id := item(100000)
		p, q := claimed(sale(line(id, 100000, 1))), claimed(sale(line(id, 100000, 1)))
		setPrice(id, 120000)
		check(t, sold(t, noProof, p), "older_list_price|- older_list_price/120000.00/-/ended")
		check(t, direct(t, q), "older_list_price|- older_list_price/120000.00/-/ended")
	})

	// The price of then counts when the tablet was in contact within the last 7 days.
	t.Run("sold before the price rose, by the age of the contact", func(t *testing.T) {
		for _, c := range []struct {
			contact time.Duration
			want    string
		}{
			{8 * 24 * time.Hour, "older_list_price|- older_list_price/120000.00/-/ended"},
			{2 * 24 * time.Hour, unmarked},
		} {
			id := item(100000)
			p := sale(line(id, 100000, 1))
			setPrice(id, 120000)
			order := sold(t, c.contact, p)
			check(t, order, c.want)
			if got := str(`SELECT total::text FROM orders WHERE id=$1`, order); got != "100000.00" {
				t.Errorf("total = %s, want the one of the tablet", got)
			}
		}
	})

	// The time proves nothing about a price that began after the sale.
	t.Run("a price that began after the sale", func(t *testing.T) {
		id := item(100000)
		p := sale(line(id, 90000, 1))
		setPrice(id, 90000)
		ago(id, 30*time.Minute)
		setPrice(id, 110000)
		ago(id, 20*time.Minute)
		check(t, sold(t, proven, p), "list_price_differs|- list_price_differs/100000.00/-/-")
	})

	t.Run("a price only another outlet had", func(t *testing.T) {
		other := newID()
		exec(`INSERT INTO outlets(id,name) VALUES($1,$2)`, other, "PH "+other)
		id := item(100000)
		set := func(price int) {
			exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,$3,$4)
			      ON CONFLICT (outlet_id,product_id,variant_size) DO UPDATE SET price=EXCLUDED.price`, other, id, size, price)
		}
		set(90000)
		ago(id, 2*time.Hour)
		set(95000)
		for _, provenAt := range []time.Duration{proven, noProof} {
			check(t, sold(t, provenAt, sale(line(id, 90000, 1))), "list_price_differs|- list_price_differs/100000.00/-/-")
		}
	})

	t.Run("general price sold after the outlet got its own", func(t *testing.T) {
		id := item(100000)
		setOutletPrice(id, 90000)
		ago(id, 2*time.Hour)
		check(t, sold(t, proven, sale(line(id, 100000, 1))), "older_list_price|- older_list_price/90000.00/-/ended")
	})

	t.Run("a size deleted since", func(t *testing.T) {
		id := item(100000)
		p, q := sale(line(id, 100000, 1)), sale(line(id, 100000, 1))
		other := sale(line(id, 77000, 1))
		exec(`DELETE FROM product_variants WHERE product_id=$1`, id)
		check(t, sold(t, proven, p), unmarked)
		check(t, sold(t, noProof, q), "not_in_price_list|- not_in_price_list/-/-/-")
		check(t, sold(t, proven, other), "list_price_differs|- list_price_differs/100000.00/-/-")
	})

	// The removed size had the price of the sale, not the one that was added in its place.
	t.Run("a size removed and added again since", func(t *testing.T) {
		paid, id := item(50000), item(40000)
		promo, err := wr.CreatePromotion(ctx, write.Promotion{Name: "PH again", Type: "buy_x_get_y", IsActive: true,
			BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1, BuyProductIDs: []string{paid},
				GetProductIDs: []string{id}, GetDiscountKind: "percentage", GetDiscountValue: 50}})
		if err != nil {
			t.Fatal(err)
		}
		free := line(id, 20000, 1)
		free["isReward"], free["rewardPromotionId"] = true, promo
		p, q := sale(line(paid, 50000, 1), free), sale(line(id, 77000, 1))
		exec(`DELETE FROM product_variants WHERE product_id=$1`, id)
		// An id before any random one, so that the order of the ids cannot give the right answer.
		exec(`INSERT INTO product_variants(id,product_id,size,price,stock,sku,erp_slug,erp_category)
		      VALUES($1,$2,$3,60000,0,$4,$4,'OTHER')`, "00000000-0000-4000-9e01-0000000000aa", id, size, "ph-again-"+id)
		gifted := sold(t, proven, p)
		check(t, gifted, "-|- -/-/-/- -/-/-/-")
		if got := grant(gifted); got != "1/40000.00/20000.00" {
			t.Errorf("grant = %s", got)
		}
		check(t, sold(t, proven, q), "list_price_differs|- list_price_differs/40000.00/-/-")
	})

	t.Run("a price that was never in the list", func(t *testing.T) {
		id := item(100000)
		setPrice(id, 120000)
		check(t, sold(t, proven, sale(line(id, 77000, 1))), "list_price_differs|- list_price_differs/100000.00/-/-")
		check(t, sold(t, noProof, sale(line(id, 77000, 1))), "list_price_differs|- list_price_differs/120000.00/-/-")
		// A general Rp0 that still stands was never the price of an outlet that has got its own since.
		own := item(0)
		p, q := sale(line(own, 0, 1)), sale(line(own, 0, 1))
		setOutletPrice(own, 50000)
		check(t, sold(t, proven, p), "list_price_differs|- list_price_differs/50000.00/-/-")
		check(t, sold(t, noProof, q), "list_price_differs|- list_price_differs/50000.00/-/-")
		// The list price is Rp0 today: the item is still in the list.
		id = item(0)
		check(t, sold(t, noProof, sale(line(id, 100000, 1))), "list_price_differs|- list_price_differs/0.00/-/-")
		// A start price of Rp0 that has ended was never a price.
		setPrice(id, 50000)
		check(t, sold(t, noProof, sale(line(id, 0, 1))), "list_price_differs|- list_price_differs/50000.00/-/-")
		check(t, sold(t, proven, sale(line(id, 0, 1))), "list_price_differs|- list_price_differs/50000.00/-/-")
	})

	t.Run("rename and new price in one transaction", func(t *testing.T) {
		id := item(100000)
		p := sale(line(id, 100000, 1))
		exec(`UPDATE product_variants SET size='60ml', price=120000 WHERE product_id=$1`, id)
		check(t, sold(t, proven, p), unmarked)
		l := line(id, 120000, 1)
		l["variantSize"] = "60ml"
		check(t, sold(t, noProof, sale(l)), unmarked)
	})

	// rename gives a size its new name as the product form does: the variant first, then the outlet's price.
	rename := func(id, to string) {
		exec(`UPDATE product_variants SET size=$2 WHERE product_id=$1 AND size=$3`, id, to, size)
		exec(`UPDATE outlet_variant_price SET variant_size=$2 WHERE product_id=$1 AND variant_size=$3`, id, to, size)
	}
	named := func(id, name string, price float64) map[string]any {
		l := line(id, price, 1)
		l["variantSize"] = name
		return sale(l)
	}

	// A new name had no price before the rename: the outlet's price is the one to compare with.
	t.Run("a new name at an outlet with its own price", func(t *testing.T) {
		id := item(100000)
		setOutletPrice(id, 150000)
		ago(id, 2*time.Hour)
		p, q := named(id, "80ml", 100000), named(id, "80ml", 100000)
		old := sale(line(id, 150000, 1))
		rename(id, "80ml")
		const marked = "list_price_differs|- list_price_differs/150000.00/-/-"
		check(t, sold(t, proven, p), marked)
		check(t, sold(t, noProof, q), marked)
		check(t, sold(t, proven, old), unmarked)
	})

	// The name was another variant's before: a late sale of that one is still honest.
	t.Run("a name that a removed variant had", func(t *testing.T) {
		id := item(100000)
		exec(`INSERT INTO product_variants(product_id,size,price,stock,sku,erp_slug,erp_category)
		      VALUES($1,'80ml',70000,0,$2,$2,'OTHER')`, id, "ph-80-"+id)
		setOutletPrice(id, 150000)
		ago(id, 2*time.Hour)
		p := named(id, "80ml", 70000)
		exec(`DELETE FROM product_variants WHERE product_id=$1 AND size='80ml'`, id)
		rename(id, "80ml")
		check(t, sold(t, proven, p), unmarked)
	})

	// One save of the product form removes a size and gives its name to another one, whose outlet price goes along.
	for name, stockRow := range map[string]bool{"with a stock row of zero": true, "without a stock row": false} {
		t.Run("a name taken over in one save "+name, func(t *testing.T) {
			id, kept := newID(), newID()
			exec(`INSERT INTO products(id,name) VALUES($1,$2)`, id, "PH "+id)
			exec(`INSERT INTO product_variants(id,product_id,size,price,stock,sku)
			      VALUES($1,$2,$3,100000,0,$4),($5,$2,'80ml',70000,0,$6)`, kept, id, size, "ph-a-"+id, newID(), "ph-b-"+id)
			if stockRow {
				exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock) VALUES($1,$2,'80ml',0)`, outlet, id)
			}
			setOutletPrice(id, 150000)
			ago(id, 2*time.Hour)
			late, after := named(id, "80ml", 70000), named(id, "80ml", 150000)
			if err := wr.UpdateProduct(ctx, id, write.Product{Name: "PH " + id, Sellable: true, IsActive: true,
				Variants: []write.Variant{{ID: kept, Size: "80ml", Price: 100000, SKU: "ph-a-" + id}}}); err != nil {
				t.Fatal(err)
			}
			if got := str(`SELECT COALESCE(string_agg(variant_size||' '||price, ','), 'none') FROM outlet_variant_price WHERE product_id=$1`, id); got != "80ml 150000.00" {
				t.Errorf("outlet price = %s", got)
			}
			check(t, sold(t, proven, late), unmarked)
			check(t, sold(t, noProof, after), unmarked)
		})
	}

	// Sizes removed and renamed in one save: the outlet's own price and its stock row stay with their size.
	t.Run("sizes renamed in one save", func(t *testing.T) {
		type change struct {
			from, to string // to "" = removed
			price    int    // the outlet's own price, with a stock row of zero; 0 = no rows
		}
		for _, c := range []struct {
			name    string
			changes []change
			want    string
			refused bool
		}{
			{"a name taken over", []change{{"50ml", "80ml", 150}, {"80ml", "", 90}}, "80ml 150", false},
			{"a name the product had twice", []change{{"50ml", "80ml", 150}, {"50ml", "", 0}}, "80ml 150", false},
			{"a name the product had twice stays", []change{{"50ml", "50ml", 150}, {"50ml", "", 0}}, "50ml 150", false},
			{"a name handed on", []change{{"50ml", "80ml", 150}, {"80ml", "100ml", 0}}, "80ml 150", false},
			{"names handed on, both with a price", []change{{"50ml", "80ml", 150}, {"80ml", "100ml", 90}}, "100ml 90,80ml 150", false},
			{"names handed on, the last one removed", []change{{"50ml", "80ml", 150}, {"80ml", "100ml", 90}, {"100ml", "", 70}}, "100ml 90,80ml 150", false},
			{"names exchanged without rows", []change{{"50ml", "80ml", 0}, {"80ml", "50ml", 0}}, "", false},
			{"names exchanged with a row", []change{{"50ml", "80ml", 150}, {"80ml", "50ml", 0}}, "50ml 150", true},
		} {
			t.Run(c.name, func(t *testing.T) {
				id := newID()
				exec(`INSERT INTO products(id,name) VALUES($1,$2)`, id, "PH "+id)
				var vs []write.Variant
				for i, ch := range c.changes {
					vid, sku := newID(), fmt.Sprintf("ph-%d-%s", i, id)
					exec(`INSERT INTO product_variants(id,product_id,size,price,stock,sku) VALUES($1,$2,$3,1000,0,$4)`, vid, id, ch.from, sku)
					if ch.price > 0 {
						exec(`INSERT INTO outlet_variant_price(outlet_id,product_id,variant_size,price) VALUES($1,$2,$3,$4)`, outlet, id, ch.from, ch.price)
						exec(`INSERT INTO outlet_variant_stock(outlet_id,product_id,variant_size,stock,par_level) VALUES($1,$2,$3,0,$4)`, outlet, id, ch.from, ch.price)
					}
					if ch.to != "" {
						vs = append(vs, write.Variant{ID: vid, Size: ch.to, Price: 1000, SKU: sku})
					}
				}
				err := wr.UpdateProduct(ctx, id, write.Product{Name: "PH " + id, Sellable: true, IsActive: true, Variants: vs})
				if c.refused != errors.Is(err, write.ErrSizeResidue) || !c.refused && err != nil {
					t.Fatalf("save: %v", err)
				}
				prices := str(`SELECT COALESCE(string_agg(variant_size||' '||price::int, ',' ORDER BY variant_size), '') FROM outlet_variant_price WHERE product_id=$1`, id)
				stock := str(`SELECT COALESCE(string_agg(variant_size||' '||par_level, ',' ORDER BY variant_size), '') FROM outlet_variant_stock WHERE product_id=$1`, id)
				if prices != c.want || stock != c.want {
					t.Errorf("prices = %q, stock rows = %q, want %q", prices, stock, c.want)
				}
			})
		}
	})

	t.Run("gifts", func(t *testing.T) {
		paid, gift := item(50000), item(40000)
		promo, err := wr.CreatePromotion(ctx, write.Promotion{Name: "PH half", Type: "buy_x_get_y", IsActive: true,
			BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1, BuyProductIDs: []string{paid},
				GetProductIDs: []string{gift}, GetDiscountKind: "percentage", GetDiscountValue: 50}})
		if err != nil {
			t.Fatal(err)
		}
		half := func() map[string]any {
			free := line(gift, 20000, 1)
			free["isReward"], free["rewardPromotionId"] = true, promo
			return sale(line(paid, 50000, 1), free)
		}
		noReason := func() map[string]any {
			free := line(gift, 0, 1)
			free["isReward"] = true
			return sale(free)
		}
		p, q, r := half(), noReason(), noReason()
		setPrice(gift, 44000)
		// Half of the price of then: no mark, and the grant holds that price.
		id := sold(t, proven, p)
		check(t, id, "-|- -/-/-/- -/-/-/-")
		if got := grant(id); got != "1/40000.00/20000.00" {
			t.Errorf("grant = %s", got)
		}
		check(t, sold(t, noProof, half()), "-|gift_price_differs -/-/-/- gift_price_differs/-/44000.00/-")
		// A marked gift is worth what it cost then.
		check(t, sold(t, proven, q), "-|gift_no_reason gift_no_reason/-/40000.00/-")
		check(t, sold(t, noProof, r), "-|gift_no_reason gift_no_reason/-/44000.00/-")
		// Also when the size is gone since.
		s, u := noReason(), noReason()
		exec(`DELETE FROM product_variants WHERE product_id=$1`, gift)
		check(t, sold(t, proven, s), "-|gift_no_reason gift_no_reason/-/40000.00/-")
		check(t, sold(t, noProof, u), "-|gift_no_reason gift_no_reason/-/-/-")
	})

	// A proven sale is judged by the list of then: a size deleted or renamed since does not mark its gift. The price
	// history does not say when a product was switched off, so the gift of one that is off stays marked.
	t.Run("a gift of an item that left the list since", func(t *testing.T) {
		const unmarked, granted = "-|- -/-/-/- -/-/-/-", "1/40000.00/20000.00"
		const marked, notGranted = "-|gift_promo_mismatch -/-/-/- gift_promo_mismatch/-/", "0/0/0"
		for _, c := range []struct{ name, change, proven, provenGrant, noProof string }{
			{"switched off", `UPDATE products SET is_active=false WHERE id=$1`, marked + "40000.00/-", notGranted, marked + "40000.00/-"},
			{"size deleted", `DELETE FROM product_variants WHERE product_id=$1`, unmarked, granted, marked + "-/-"},
			{"size renamed", `UPDATE product_variants SET size='60ml' WHERE product_id=$1`, unmarked, granted, marked + "-/-"},
		} {
			t.Run(c.name, func(t *testing.T) {
				paid, gift := item(50000), item(40000)
				promo, err := wr.CreatePromotion(ctx, write.Promotion{Name: "PH gone " + c.name, Type: "buy_x_get_y", IsActive: true,
					BXGYConfig: &write.BXGYConfigInput{BuyQuantity: 1, GetQuantity: 1, BuyProductIDs: []string{paid},
						GetProductIDs: []string{gift}, GetDiscountKind: "percentage", GetDiscountValue: 50}})
				if err != nil {
					t.Fatal(err)
				}
				half := func() map[string]any {
					free := line(gift, 20000, 1)
					free["isReward"], free["rewardPromotionId"] = true, promo
					return sale(line(paid, 50000, 1), free)
				}
				p, q := half(), half()
				exec(c.change, gift)
				id := sold(t, proven, p)
				check(t, id, c.proven)
				if got := grant(id); got != c.provenGrant {
					t.Errorf("grant = %s, want %s", got, c.provenGrant)
				}
				id = sold(t, noProof, q)
				check(t, id, c.noProof)
				if got := grant(id); got != notGranted {
					t.Errorf("grant without proof = %s", got)
				}
			})
		}
	})

	// The gifts of a bundle promotion and of a spin wheel are judged by the price of then too.
	t.Run("bundle gift and spin prize", func(t *testing.T) {
		// Two bottles for 70000: the other bottle must not be cheaper than the freed one.
		paid, gift := item(50000), item(40000)
		bundle, err := wr.CreatePromotion(ctx, write.Promotion{Name: "PH bundle", Type: "bundle", IsActive: true,
			BundleConfig: &write.BundleConfigInput{BundlePrice: 70000,
				Slots: []write.BundleSlotInput{{ProductKeys: []string{paid, gift}, Quantity: 2}}}})
		if err != nil {
			t.Fatal(err)
		}
		prize := item(40000)
		wheel, err := wr.CreatePromotion(ctx, write.Promotion{Name: "PH wheel", Type: "spin_wheel", IsActive: true,
			SpinWheelConfig: &write.SpinWheelConfigInput{BundlesPerSpin: 1,
				Prizes: []write.SpinWheelPrizeInput{{ProductID: prize, VariantSize: size}}}})
		if err != nil {
			t.Fatal(err)
		}
		giftLine := func(id string, price float64, promo string) map[string]any {
			l := line(id, price, 1)
			l["isReward"], l["rewardPromotionId"] = true, promo
			return l
		}
		freed := sale(line(paid, 50000, 1), giftLine(gift, 20000, bundle))
		piece := line(paid, 50000, 1)
		piece["bundleGroup"], piece["bundleRole"], piece["bundlePrice"], piece["bundleBasisPrice"] = 1, "large", 850000, 1200000
		spun := sale(piece, giftLine(prize, 0, wheel))
		// A prize whose id is written in capitals is not confirmed, and its grant still holds the price of then.
		capitals := sale(maps.Clone(piece), giftLine(strings.ToUpper(prize), 0, wheel))
		setPrice(gift, 60000)
		setPrice(prize, 44000)
		id := sold(t, proven, freed)
		check(t, id, "-|- -/-/-/- -/-/-/-")
		if got := grant(id); got != "1/40000.00/20000.00" {
			t.Errorf("bundle grant = %s", got)
		}
		id = sold(t, proven, spun)
		check(t, id, "-|- -/-/-/- -/-/-/-")
		if got := grant(id); got != "1/40000.00/0.00" {
			t.Errorf("spin grant = %s", got)
		}
		id = sold(t, proven, capitals)
		check(t, id, "-|gift_promo_mismatch -/-/-/- gift_promo_mismatch/-/40000.00/-")
		if got := grant(id); got != "1/40000.00/0.00" {
			t.Errorf("grant of the id in capitals = %s", got)
		}
	})

	exec(`INSERT INTO shifts(id,outlet_id,cashier_id,cashier_name,status,opened_at) VALUES($1,$2,$3,'PH','open',now() - interval '4 hours')`,
		newID(), outlet, cashier)
	shift := str(`SELECT id::text FROM shifts WHERE outlet_id=$1`, outlet)
	inShift := func(lines ...map[string]any) map[string]any {
		p := sale(lines...)
		p["shiftId"] = shift
		return p
	}
	void := func(t *testing.T, id, mode string) {
		t.Helper()
		if code, _, raw := call("/orders/"+id+"/void", "", map[string]any{"reasonCode": "salah_barang", "mode": mode, "clientVoidUuid": newID()}); code != http.StatusOK {
			t.Fatalf("void %s: %d %s", mode, code, raw)
		}
	}
	replacementOf := func(t *testing.T, id string) string {
		t.Helper()
		return str(`SELECT id::text FROM orders WHERE replaces_order_id=$1`, id)
	}
	// A tablet's correction: voided for later and then replaced, or sent with the void.
	ways := map[string]func(t *testing.T, original string, provenAt time.Duration, p map[string]any) string{
		"later": func(t *testing.T, original string, provenAt time.Duration, p map[string]any) string {
			t.Helper()
			void(t, original, "later")
			p["replacesOrderId"] = original
			send(t, batchItem(p, provenAt))
			return replacementOf(t, original)
		},
		"with the void": func(t *testing.T, original string, provenAt time.Duration, p map[string]any) string {
			t.Helper()
			it := batchItem(p, provenAt)
			it["type"] = "void"
			it["payload"] = map[string]any{"orderId": original, "reasonCode": "salah_barang", "mode": "replace",
				"deviceId": device, "orderUuid": newID(), "replacement": p}
			send(t, it)
			return replacementOf(t, original)
		},
	}

	for name, way := range ways {
		t.Run("correction "+name+" at the price of its own time", func(t *testing.T) {
			first, other := item(70000), item(60000)
			original := sold(t, 3*time.Hour, inShift(line(first, 70000, 1)))
			setPrice(other, 70000)
			ago(other, 2*time.Hour)
			p := inShift(line(other, 70000, 1))
			setPrice(other, 75000)
			check(t, way(t, original, proven, p), unmarked)
		})

		t.Run("correction "+name+" without proof", func(t *testing.T) {
			first, other := item(60000), item(60000)
			original := sold(t, noProof, inShift(line(first, 60000, 1)))
			p := claimed(inShift(line(other, 60000, 1)))
			setPrice(other, 70000)
			check(t, way(t, original, noProof, p), "older_list_price|- older_list_price/70000.00/-/ended")
		})

		// The size is gone when the sale and its correction arrive: with proof both had its price.
		t.Run("correction "+name+" of a size deleted since", func(t *testing.T) {
			for _, c := range []struct {
				provenAt time.Duration
				want     string
			}{{proven, unmarked}, {noProof, "not_in_price_list|- not_in_price_list/-/-/-"}} {
				id := item(100000)
				p, q := inShift(line(id, 100000, 1)), inShift(line(id, 100000, 1))
				exec(`DELETE FROM product_variants WHERE product_id=$1`, id)
				original := sold(t, c.provenAt, p)
				check(t, original, c.want)
				check(t, way(t, original, c.provenAt, q), c.want)
			}
		})

		t.Run("correction "+name+" keeps an older price", func(t *testing.T) {
			id := item(100000)
			l := line(id, 100000, 1)
			p := inShift(l)
			setPrice(id, 120000)
			original := sold(t, noProof, p)
			setPrice(id, 130000)
			repl := way(t, original, noProof, inShift(l))
			check(t, repl, "older_list_price|- older_list_price/120000.00/-/ended")
			if got := str(`SELECT count(DISTINCT old_price_until)::text FROM order_items WHERE order_id IN ($1,$2)`, original, repl); got != "1" {
				t.Errorf("the replacement has another older price: %s", got)
			}
		})
	}

	t.Run("backoffice correction keeps an older price", func(t *testing.T) {
		id := item(100000)
		p := inShift(line(id, 100000, 1))
		setPrice(id, 120000)
		ids := []string{sold(t, noProof, p)}
		for range 2 {
			void(t, ids[len(ids)-1], "replace")
			ids = append(ids, replacementOf(t, ids[len(ids)-1]))
			check(t, ids[len(ids)-1], "older_list_price|- older_list_price/120000.00/-/ended")
		}
		if got := str(`SELECT count(DISTINCT old_price_until)::text FROM order_items WHERE order_id = ANY($1::uuid[])`, ids); got != "1" {
			t.Errorf("older price times = %s, want the one of the first sale", got)
		}
	})
}
