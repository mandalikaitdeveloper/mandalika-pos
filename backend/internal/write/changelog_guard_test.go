package write

import (
	"go/ast"
	"go/parser"
	"go/token"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/mandalika/pos-backend/internal/changelog"
)

// Riwayat Perubahan guard. Every function that writes a table the change log follows
// (changelog.Columns) must be listed here: it writes the row itself, another listed function
// writes it, or there is a reason why the write is not a change somebody made. A new writer
// therefore cannot appear without somebody deciding. The gate CL proves the rows end to end.
//
// Of outlet_variant_stock only the column available counts: stock and its levels belong to
// Inventori, which keeps its own history.

type clWriter struct {
	tables string // the followed tables it writes, sorted, separated by spaces
	// by is the function that writes the row for this one, and callers every function that calls
	// it, so a new caller is noticed. Both empty: the function writes the row itself.
	by      string
	callers []string
	reason  string // why no row is written
}

var changeLogWriters = map[string]clWriter{
	// Users and rights.
	"internal/auth/store.go:CreateUser":             {tables: "user_permissions users"},
	"internal/auth/store.go:UpdateUser":             {tables: "user_permissions users"},
	"internal/auth/store.go:DeleteUser":             {tables: "users"},
	"internal/auth/store.go:SetReceivePin":          {tables: "users"},
	"internal/auth/store.go:ClearReceivePin":        {tables: "users"},
	"internal/auth/store.go:ResetPassword":          {tables: "users"},
	"internal/auth/store.go:ChangeOwnPassword":      {tables: "users"},
	"internal/auth/store.go:replaceExtras":          {tables: "user_outlets", by: "internal/auth/store.go:UpdateUser", callers: []string{"CreateUser", "UpdateUser"}},
	"internal/auth/store.go:bumpPermVersion":        {tables: "users", reason: "a counter that follows a change of rights, which has its own row"},
	"internal/write/stockcount.go:CreateCustomRole": {tables: "custom_roles"},
	"internal/write/stockcount.go:UpdateCustomRole": {tables: "custom_role_permissions custom_roles"},
	"internal/write/stockcount.go:DeleteCustomRole": {tables: "custom_roles"},
	"internal/write/stockcount.go:insertRolePerms":  {tables: "custom_role_permissions", by: "internal/write/stockcount.go:UpdateCustomRole", callers: []string{"CreateCustomRole", "UpdateCustomRole"}},

	// Products, outlet prices and bundle prices.
	"internal/write/catalog.go:CreateProduct":          {tables: "products"},
	"internal/write/catalog.go:deleteProduct":          {tables: "products"},
	"internal/write/catalog.go:updateProduct":          {tables: "product_variants"},
	"internal/write/catalog.go:setProductOutletConfig": {tables: "outlet_variant_price outlet_variant_stock"},
	"internal/write/catalog.go:updateProductRow":       {tables: "products", by: "internal/write/catalog.go:updateProduct", callers: []string{"updateProduct"}},
	"internal/write/catalog.go:moveVariantKeys":        {tables: "outlet_variant_price", by: "internal/write/catalog.go:updateProduct", callers: []string{"moveRenamedKeys"}},
	"internal/write/catalog.go:dropRemovedVariants":    {tables: "outlet_variant_price product_variants", by: "internal/write/catalog.go:updateProduct", callers: []string{"updateProduct"}},
	"internal/write/catalog.go:insertVariants":         {tables: "product_variants", by: "internal/write/catalog.go:CreateProduct", callers: []string{"CreateProduct"}},
	"internal/write/bundles.go:UpdateBundleSettings":   {tables: "bundle_prices outlets"},
	"internal/write/bundle_groups.go:CreatePriceGroup": {tables: "price_groups"},
	"internal/write/bundle_groups.go:RenamePriceGroup": {tables: "price_groups"},
	"internal/write/bundle_groups.go:DeletePriceGroup": {tables: "price_groups"},

	// Promotions, discount codes and customers.
	"internal/write/promotion.go:CreatePromotion":             {tables: "promotions"},
	"internal/write/promotion.go:UpdatePromotion":             {tables: "promotions"},
	"internal/write/promotion.go:DeletePromotion":             {tables: "promotions"},
	"internal/write/discount_code.go:CreateDiscountCode":      {tables: "discount_codes"},
	"internal/write/discount_code.go:UpdateDiscountCode":      {tables: "discount_codes"},
	"internal/write/discount_code.go:DeleteDiscountCode":      {tables: "discount_codes"},
	"internal/write/discount_code.go:insertDiscountCodeBatch": {tables: "discount_codes"},
	"internal/write/customer.go:deleteCustomerTx":             {tables: "discount_codes"},
	"internal/service/order.go:createOrderBody":               {tables: "discount_codes", reason: "usage_count follows sales, which write nothing into the log"},
	"internal/service/refund.go:RefundLinesTx":                {tables: "discount_codes", reason: "usage_count follows sales, which write nothing into the log"},
	"internal/service/void.go:releaseVoidCodes":               {tables: "discount_codes", reason: "usage_count follows sales, which write nothing into the log"},

	// Settings, outlets, templates, layouts and the pilot outlet.
	"internal/write/settings.go:UpdateAppSettingsBy":            {tables: "app_settings"},
	"internal/write/settings.go:UpdateLoyaltySettings":          {tables: "loyalty_settings"},
	"internal/write/inventory_approval.go:setApprovalSwitch":    {tables: "app_settings", by: "internal/write/settings.go:UpdateAppSettingsBy", callers: []string{"UpdateAppSettingsBy"}},
	"internal/write/receipt_links.go:SetWaReceiptTemplate":      {tables: "app_settings"},
	"internal/write/receipt_links.go:UpdateReceiptPageSettings": {tables: "app_settings"},
	"internal/write/loyalty.go:CreateLoyaltyCondition":          {tables: "loyalty_conditions"},
	"internal/write/loyalty.go:UpdateLoyaltyCondition":          {tables: "loyalty_conditions"},
	"internal/write/loyalty.go:DeleteLoyaltyCondition":          {tables: "loyalty_conditions"},
	"internal/write/outlet.go:CreateOutlet":                     {tables: "outlets"},
	"internal/write/outlet.go:UpdateOutlet":                     {tables: "outlets"},
	"internal/write/warehouse.go:CreateWarehouse":               {tables: "warehouses"},
	"internal/write/warehouse.go:UpdateWarehouse":               {tables: "warehouses"},
	"internal/write/warehouse.go:deleteWarehouse":               {tables: "warehouses"},
	"internal/write/receipt_templates.go:CreateReceiptTemplate": {tables: "receipt_templates"},
	"internal/write/receipt_templates.go:UpdateReceiptTemplate": {tables: "receipt_templates"},
	"internal/write/receipt_templates.go:DeleteReceiptTemplate": {tables: "receipt_templates"},
	"internal/write/receipt_templates.go:AssignReceiptTemplate": {tables: "outlets"},
	"internal/write/pos_layouts.go:CreatePosLayout":             {tables: "pos_layouts"},
	"internal/write/pos_layouts.go:UpdatePosLayout":             {tables: "pos_layouts"},
	"internal/write/pos_layouts.go:DeletePosLayout":             {tables: "pos_layouts"},
	"internal/write/pos_layouts.go:AssignPosLayout":             {tables: "outlets"},
	"internal/write/ota.go:SetOtaPilotOutlet":                   {tables: "ota_settings"},

	// CSV imports: commitImport writes one row for the file.
	"internal/write/import_products.go:insertImportedProducts": {tables: "products", by: "internal/write/import.go:commitImport", callers: []string{"applyProductPlan"}},
	"internal/write/import_products.go:updateImportedProducts": {tables: "products", by: "internal/write/import.go:commitImport", callers: []string{"applyProductPlan"}},
	"internal/write/import_products.go:writeImportedVariants":  {tables: "outlet_variant_price product_variants", by: "internal/write/import.go:commitImport", callers: []string{"applyProductPlan"}},
	"internal/write/import_skumapping.go:applySkuMappingPlan":  {tables: "product_variants products", by: "internal/write/import.go:commitImport", callers: []string{"planSkuMappingImport"}},

	// ERP pull: applyPage writes one row for the items of a page, reconcileVariants its own.
	"internal/integration/erp/catalog_store.go:applyFGItem":       {tables: "product_variants", by: "internal/integration/erp/catalog_store.go:applyPage", callers: []string{"ApplyFG"}},
	"internal/integration/erp/catalog_store.go:applyOutletItem":   {tables: "outlets", by: "internal/integration/erp/catalog_store.go:applyPage"},
	"internal/integration/erp/catalog_store.go:createOutlet":      {tables: "outlets", by: "internal/integration/erp/catalog_store.go:applyPage", callers: []string{"applyOutletItem"}},
	"internal/integration/erp/catalog_store.go:othersProduct":     {tables: "products", by: "internal/integration/erp/catalog_store.go:applyPage", callers: []string{"applyFGItem"}},
	"internal/integration/erp/catalog_store.go:fragranceProduct":  {tables: "products", by: "internal/integration/erp/catalog_store.go:applyPage", callers: []string{"applyFGItem"}},
	"internal/integration/erp/catalog_store.go:reconcileVariants": {tables: "product_variants"},
	"internal/integration/erp/catalog_source.go:syncProduct":      {tables: "products", by: "internal/integration/erp/catalog_store.go:applyPage", callers: []string{"applyFGItem", "reconcileVariants"}},
	"internal/integration/erp/catalog_source.go:storeSource":      {tables: "product_variants", reason: "what the ERP calls the item, kept for itself"},
	"internal/integration/erp/catalog_store.go:skipUnchangedFG":   {tables: "product_variants", reason: "the time of the last pull only"},
	"internal/integration/erp/outlet_push.go:linkPushed":          {tables: "outlets", reason: "the ERP link of an outlet, which the log does not follow"},
}

var clWriteSQL = func() map[string]*regexp.Regexp {
	out := map[string]*regexp.Regexp{}
	for table := range changelog.Columns {
		out[table] = regexp.MustCompile(`(?is)\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+` + table + `\b`)
	}
	out["outlet_variant_stock"] = regexp.MustCompile(`(?is)\bINSERT\s+INTO\s+outlet_variant_stock\b[^)]*\bavailable\b` +
		`|\bUPDATE\s+outlet_variant_stock\b.*?\bSET\b.*?\bavailable\s*=`)
	return out
}()

var (
	clDynamicSQL = regexp.MustCompile(`(?is)\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+\?`)
	clLogWrite   = regexp.MustCompile(`(?is)\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM|TRUNCATE)\s+change_log\b`)
)

// clFunc is what the guard reads of one function, or of one package-level declaration.
type clFunc struct {
	tables   []string
	logs     bool // calls changelog.Created or Event, or Done of a tracker
	writeLog bool // writes change_log itself
	calls    map[string]bool
}

// clText is a string expression with the parts that are no literal as "?".
func clText(e ast.Expr) (string, bool) {
	switch x := e.(type) {
	case *ast.BasicLit:
		if x.Kind != token.STRING {
			return "", false
		}
		s, err := strconv.Unquote(x.Value)
		return s, err == nil
	case *ast.BinaryExpr:
		if x.Op != token.ADD {
			return "", false
		}
		a, okA := clText(x.X)
		b, okB := clText(x.Y)
		if !okA {
			a = "?"
		}
		if !okB {
			b = "?"
		}
		return a + b, okA || okB
	case *ast.ParenExpr:
		return clText(x.X)
	}
	return "", false
}

func clRead(node ast.Node) clFunc {
	f := clFunc{calls: map[string]bool{}}
	var texts []string
	tables := map[string]bool{}
	ast.Inspect(node, func(n ast.Node) bool {
		switch x := n.(type) {
		case *ast.BinaryExpr, *ast.BasicLit:
			if s, ok := clText(x.(ast.Expr)); ok {
				texts = append(texts, s)
			}
		case *ast.CallExpr:
			name := calleeName(x)
			f.calls[name] = true
			sel, ok := x.Fun.(*ast.SelectorExpr)
			if !ok {
				return true
			}
			if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "changelog" && (name == "Created" || name == "Event") {
				f.logs = true
			}
			if name == "Done" && len(x.Args) == 2 {
				f.logs = true
			}
			// r.delete and r.deleteLogged take the table as an argument.
			if (name == "delete" || name == "deleteLogged") && len(x.Args) > 2 {
				if table, ok := clText(x.Args[2]); ok && clWriteSQL[table] != nil {
					tables[table] = true
				}
			}
		}
		return true
	})
	dynamic := slices.ContainsFunc(texts, clDynamicSQL.MatchString)
	for _, s := range texts {
		f.writeLog = f.writeLog || clLogWrite.MatchString(s)
		for table, re := range clWriteSQL {
			// A statement built with a table name writes every followed table the function names.
			if re.MatchString(s) || dynamic && s == table && table != "outlet_variant_stock" {
				tables[table] = true
			}
		}
	}
	for table := range tables {
		f.tables = append(f.tables, table)
	}
	slices.Sort(f.tables)
	return f
}

// clParse reads every function and package-level declaration of one file, keyed "path:name".
func clParse(t *testing.T, path, src string) map[string]clFunc {
	t.Helper()
	file, err := parser.ParseFile(token.NewFileSet(), path, src, 0)
	if err != nil {
		t.Fatalf("parse %s: %v", path, err)
	}
	out := map[string]clFunc{}
	for _, d := range file.Decls {
		switch x := d.(type) {
		case *ast.FuncDecl:
			out[path+":"+x.Name.Name] = clRead(x)
		case *ast.GenDecl:
			for _, spec := range x.Specs {
				if v, ok := spec.(*ast.ValueSpec); ok {
					out[path+":"+v.Names[0].Name] = clRead(v)
				}
			}
		}
	}
	return out
}

func clName(key string) string { return key[strings.LastIndex(key, ":")+1:] }

func clDir(key string) string { return key[:strings.LastIndex(key, "/")] }

// clCheck compares the functions found with the list and returns what is wrong.
func clCheck(funcs map[string]clFunc, list map[string]clWriter) (bad []string) {
	// writes reports whether the function writes a row, itself or through functions of its
	// package that do, such as deleteLogged.
	var reaches func(key string, depth int) bool
	reaches = func(key string, depth int) bool {
		f := funcs[key]
		if f.logs {
			return true
		}
		if depth == 0 {
			return false
		}
		for other := range funcs {
			if clDir(other) == clDir(key) && f.calls[clName(other)] && reaches(other, depth-1) {
				return true
			}
		}
		return false
	}
	// Two steps: SetReceivePin to updatePinClearingLockouts to the function that writes the event.
	writes := func(key string) bool { return reaches(key, 2) }
	callersOf := func(name string) (out []string) {
		for key, f := range funcs {
			if f.calls[name] {
				out = append(out, clName(key))
			}
		}
		slices.Sort(out)
		return slices.Compact(out)
	}
	for key, f := range funcs {
		if f.writeLog && !strings.HasPrefix(key, "internal/changelog/") {
			bad = append(bad, key+" writes change_log: only package changelog may")
		}
		// fsmigrate is an offline tool that fills an empty database: nobody changes anything.
		if len(f.tables) == 0 || strings.HasPrefix(key, "internal/fsmigrate/") {
			continue
		}
		got := strings.Join(f.tables, " ")
		w, ok := list[key]
		switch {
		case !ok:
			bad = append(bad, key+" writes "+got+" and is not in changeLogWriters: write the row, or say why not")
		case w.tables != got:
			bad = append(bad, key+" writes "+got+", listed "+w.tables)
		case w.reason != "":
		case w.by == "":
			if !writes(key) {
				bad = append(bad, key+" does not write its change log row")
			}
		default:
			if _, ok := funcs[w.by]; !ok || !writes(w.by) {
				bad = append(bad, key+": "+w.by+" does not write the change log row")
			}
			want := slices.Sorted(slices.Values(w.callers))
			if found := callersOf(clName(key)); !slices.Equal(found, want) {
				bad = append(bad, key+" is called by "+strings.Join(found, ",")+", listed "+strings.Join(want, ",")+
					": every caller must lead to a change log row")
			}
		}
	}
	for key := range list {
		if len(funcs[key].tables) == 0 {
			bad = append(bad, key+" is listed but writes no followed table: remove the stale entry")
		}
	}
	slices.Sort(bad)
	return bad
}

func TestChangeLogEveryWriterIsDecided(t *testing.T) {
	funcs := map[string]clFunc{}
	for path, src := range goSources(t, backendRoot(t)) {
		if !strings.HasPrefix(path, "internal/") && !strings.HasPrefix(path, "cmd/") {
			continue
		}
		for key, f := range clParse(t, path, src) {
			funcs[key] = f
		}
	}
	for _, v := range clCheck(funcs, changeLogWriters) {
		t.Error(v)
	}
}

// The checker must really fail on bad shapes; a guard that cannot fail guards nothing.
func TestChangeLogGuardRejectsBadShapes(t *testing.T) {
	const logged = `package p
func f(ctx C, t T) error {
	tracked, _ := changelog.Begin(ctx, t, k, id)
	_, _ = t.Exec(ctx, "UPDATE app_settings SET tax_rate=1")
	return tracked.Done(ctx, t)
}`
	cases := []struct {
		name, src string
		list      map[string]clWriter
		wantBad   string // "" = fine
	}{
		{"logged", logged, map[string]clWriter{"internal/p/a.go:f": {tables: "app_settings"}}, ""},
		{"not listed", logged, nil, "not in changeLogWriters"},
		{"begin without done", `package p
func f(ctx C, t T) { _, _ = changelog.Begin(ctx, t, k, id); t.Exec(ctx, "UPDATE outlets SET name='x'") }`,
			map[string]clWriter{"internal/p/a.go:f": {tables: "outlets"}}, "does not write its change log row"},
		{"a new table in a listed function", logged, map[string]clWriter{"internal/p/a.go:f": {tables: "outlets"}}, "listed outlets"},
		{"joined statement on two lines", "package p\nfunc f() { x(`INSERT INTO\n  products (` + cols + `) VALUES (1)`) }",
			nil, "writes products"},
		{"table argument", `package p
func f(r R) error { return r.delete(ctx, "promotions", "promotions", id) }`, nil, "writes promotions"},
		{"built table name", `package p
func f() { for _, tb := range []string{"outlet_variant_price"} { x("UPDATE " + tb + " SET variant_size=1") } }`,
			nil, "writes outlet_variant_price"},
		{"statement in a constant", `package p
const q = "DELETE FROM users WHERE id=$1"`, nil, "writes users"},
		{"availability counts", `package p
func f() { x("INSERT INTO outlet_variant_stock (outlet_id, available) VALUES (1,true)") }`, nil, "outlet_variant_stock"},
		{"stock does not", `package p
func f() { x("UPDATE outlet_variant_stock SET stock=1 WHERE available") }`, nil, ""},
		{"writing the log", `package p
func f() { x("DELETE FROM change_log") }`, nil, "only package changelog may"},
		{"helper with a new caller", `package p
func helper() { x("UPDATE products SET name='x'") }
func a(ctx C, t T) { helper(); changelog.Created(ctx, t, k, id) }
func b() { helper() }`,
			map[string]clWriter{"internal/p/a.go:helper": {tables: "products", by: "internal/p/a.go:a", callers: []string{"a"}}},
			"is called by a,b"},
		{"logger that does not log", `package p
func helper() { x("UPDATE products SET name='x'") }
func a() { helper() }`,
			map[string]clWriter{"internal/p/a.go:helper": {tables: "products", by: "internal/p/a.go:a", callers: []string{"a"}}},
			"does not write the change log row"},
		{"stale entry", `package p
func f() {}`, map[string]clWriter{"internal/p/a.go:f": {tables: "users"}}, "stale entry"},
	}
	for _, c := range cases {
		got := clCheck(clParse(t, "internal/p/a.go", c.src), c.list)
		switch {
		case c.wantBad == "" && len(got) != 0:
			t.Errorf("%s: %q, want nothing", c.name, got)
		case c.wantBad != "" && !strings.Contains(strings.Join(got, "\n"), c.wantBad):
			t.Errorf("%s: %q, want %q", c.name, got, c.wantBad)
		}
	}
}
