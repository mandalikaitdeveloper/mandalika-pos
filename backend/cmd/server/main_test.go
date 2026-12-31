package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"slices"
	"testing"
)

// The clean-ups of Riwayat Perubahan run at every start, after the migrations. main needs a real
// database and listens until a signal, so its calls are read from the source.
func TestStartCleansTheChangeLog(t *testing.T) {
	file, err := parser.ParseFile(token.NewFileSet(), "main.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	var calls []string
	ast.Inspect(file, func(n ast.Node) bool {
		if call, ok := n.(*ast.CallExpr); ok {
			if sel, ok := call.Fun.(*ast.SelectorExpr); ok {
				if x, ok := sel.X.(*ast.Ident); ok {
					calls = append(calls, x.Name+"."+sel.Sel.Name)
				}
			}
		}
		return true
	})
	migrate := slices.Index(calls, "database.Migrate")
	for _, want := range []string{"changelog.Purge", "changelog.ForgetDeletedCustomers"} {
		if at := slices.Index(calls, want); migrate < 0 || at < migrate {
			t.Errorf("%s is not called after database.Migrate", want)
		}
	}
}
