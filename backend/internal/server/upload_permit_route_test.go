package server

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/config"
	"github.com/mandalika/pos-backend/internal/coverage"
)

// An upload permit on the REAL router: each folder asks for the permission of the page that saves
// the picture. Signing touches no database, so the harness's lazy pool is enough.
func TestUploadPermitFollowsTheFolder(t *testing.T) {
	router, _ := newRouteHarnessCfg(t, func(c *config.Config) {
		c.CloudinaryName, c.CloudinaryKey, c.CloudinarySecret = "demo", "key", "secret"
	})
	token := func(role string, perms ...string) string {
		t.Helper()
		tok, err := auth.IssueAccessCov(routeHarnessSecret, time.Hour, adminUID, role, "", perms, 0, coverage.Coverage{All: true})
		if err != nil {
			t.Fatal(err)
		}
		return tok
	}
	type answer struct {
		Data map[string]json.RawMessage `json:"data"`
	}
	sign := func(tok, body string) (int, answer) {
		t.Helper()
		rec := send(router, http.MethodPost, "/api/v1/uploads/sign", tok, body)
		var out answer
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}

	folders := map[string]string{
		"mandalika-pos/products":   "manage_products",
		"mandalika-pos/settings":   "manage_settings",
		"mandalika-pos/outlets":    "manage_outlets",
		"mandalika-pos/warehouses": "manage_inventory",
	}
	admin, none := token("admin"), token("manager")
	for folder, needed := range folders {
		body := `{"folder":"` + folder + `"}`
		for _, held := range folders {
			want := http.StatusForbidden
			if held == needed {
				want = http.StatusOK
			}
			if code, _ := sign(token("manager", held), body); code != want {
				t.Errorf("%s with %s = %d, want %d", folder, held, code, want)
			}
		}
		if code, _ := sign(admin, body); code != http.StatusOK {
			t.Errorf("%s as admin = %d, want 200", folder, code)
		}
		if code, _ := sign(none, body); code != http.StatusForbidden {
			t.Errorf("%s without a permission = %d, want 403", folder, code)
		}
	}

	if code, _ := sign(none, `{`); code != http.StatusForbidden {
		t.Errorf("broken body without a permission = %d, want 403", code)
	}
	if code, _ := sign(admin, `{`); code != http.StatusBadRequest {
		t.Errorf("broken body = %d, want 400", code)
	}
	if code, _ := sign(admin, `{"folder":"mandalika-pos/other"}`); code != http.StatusBadRequest {
		t.Errorf("unknown folder = %d, want 400", code)
	}

	code, got := sign(token("manager", "manage_products"), `{}`)
	if code != http.StatusOK || string(got.Data["folder"]) != `"mandalika-pos/products"` {
		t.Errorf("no folder = %d %s, want 200 for the products folder", code, got.Data["folder"])
	}
	if _, ok := got.Data["fields"]; ok {
		t.Errorf("answer without forwardsFields lists fields: %s", got.Data["fields"])
	}

	code, got = sign(admin, `{"folder":"mandalika-pos/settings","forwardsFields":true}`)
	var fields map[string]string
	_ = json.Unmarshal(got.Data["fields"], &fields)
	if code != http.StatusOK || len(fields) != 5 {
		t.Fatalf("forwardsFields = %d %v, want 200 with five fields", code, fields)
	}
	for _, k := range []string{"allowed_formats", "folder", "overwrite", "public_id", "timestamp"} {
		if fields[k] == "" {
			t.Errorf("field %s missing from %v", k, fields)
		}
	}
}
