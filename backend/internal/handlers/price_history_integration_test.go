package handlers

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/oapi-codegen/nullable"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/db"
	"github.com/mandalika/pos-backend/internal/integration/erp"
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
		"50ml|g|120000.00", "50ml|A|95000.00", "55ml|A|-")
	added("import renames a size and changes its price", csvImport("PH Melati,PH,,,60ml,135000,PH-50,,,,", "ph-3"),
		"55ml|g|130000.00", "55ml|A|95000.00", "60ml|A|-")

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
	}, "60ml|g|135000.00", "60ml|A|95000.00", "65ml|A|-")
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
