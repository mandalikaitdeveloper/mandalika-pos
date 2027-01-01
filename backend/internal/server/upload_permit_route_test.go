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
		Data  map[string]json.RawMessage `json:"data"`
		Error string                     `json:"error"`
	}
	sign := func(tok, body string) (int, answer) {
		t.Helper()
		rec := send(router, http.MethodPost, "/api/v1/uploads/sign", tok, body)
		var out answer
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}
	// A permit always names one new picture, so it always carries the five signed fields.
	wantPermit := func(what string, code int, got answer, folder string) {
		t.Helper()
		var fields map[string]string
		_ = json.Unmarshal(got.Data["fields"], &fields)
		if code != http.StatusOK || string(got.Data["folder"]) != `"`+folder+`"` || len(fields) != 5 {
			t.Errorf("%s = %d %s %v, want 200 for %s with five fields", what, code, got.Data["folder"], fields, folder)
			return
		}
		for _, k := range []string{"allowed_formats", "folder", "overwrite", "public_id", "timestamp"} {
			if fields[k] == "" {
				t.Errorf("%s: field %s missing from %v", what, k, fields)
			}
		}
	}

	folders := map[string]string{
		"mandalika-pos/products":   "manage_products",
		"mandalika-pos/settings":   "manage_settings",
		"mandalika-pos/outlets":    "manage_outlets",
		"mandalika-pos/warehouses": "manage_inventory",
	}
	admin, none := token("admin"), token("manager")
	for folder, needed := range folders {
		body := `{"folder":"` + folder + `","forwardsFields":true}`
		for _, held := range folders {
			code, got := sign(token("manager", held), body)
			if held == needed {
				wantPermit(folder+" with "+held, code, got, folder)
			} else if code != http.StatusForbidden {
				t.Errorf("%s with %s = %d, want 403", folder, held, code)
			}
		}
		code, got := sign(admin, body)
		wantPermit(folder+" as admin", code, got, folder)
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
	if code, got := sign(admin, `{"folder":"mandalika-pos/other","forwardsFields":true}`); code != http.StatusBadRequest || got.Error != "unknown upload folder" {
		t.Errorf("unknown folder = %d %q, want 400 unknown upload folder", code, got.Error)
	}

	for _, body := range []string{`{"forwardsFields":true}`, `{"folder":"","forwardsFields":true}`} {
		code, got := sign(token("manager", "manage_products"), body)
		wantPermit(body, code, got, "mandalika-pos/products")
	}
}

// A page that does not say it forwards every signed field gets no permit.
func TestUploadPermitNeedsTheFieldsFlag(t *testing.T) {
	router, _ := newRouteHarnessCfg(t, func(c *config.Config) {
		c.CloudinaryName, c.CloudinaryKey, c.CloudinarySecret = "demo", "key", "secret"
	})
	admin, err := auth.IssueAccessCov(routeHarnessSecret, time.Hour, adminUID, "admin", "", nil, 0, coverage.Coverage{All: true})
	if err != nil {
		t.Fatal(err)
	}
	other, err := auth.IssueAccessCov(routeHarnessSecret, time.Hour, adminUID, "manager", "", []string{"manage_products"}, 0, coverage.Coverage{All: true})
	if err != nil {
		t.Fatal(err)
	}
	const reload = "Muat ulang halaman Backoffice, lalu unggah gambar lagi."
	for _, body := range []string{"", `{}`, `{"folder":"mandalika-pos/settings"}`, `{"forwardsFields":false}`, `{"forwardsFields":null}`} {
		rec := send(router, http.MethodPost, "/api/v1/uploads/sign", admin, body)
		var out struct {
			Data  json.RawMessage `json:"data"`
			Error string          `json:"error"`
		}
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		if rec.Code != http.StatusBadRequest || out.Error != reload || string(out.Data) != "null" {
			t.Errorf("%q = %d %s, want 400 with %q and no permit", body, rec.Code, rec.Body.String(), reload)
		}
	}
	// The right to the folder is asked for first.
	if rec := send(router, http.MethodPost, "/api/v1/uploads/sign", other, `{"folder":"mandalika-pos/settings"}`); rec.Code != http.StatusForbidden {
		t.Errorf("without the folder's right and without the flag = %d, want 403", rec.Code)
	}
}

// Without the picture service's account there is no permit, and the answer says so.
func TestUploadPermitWithoutPictureService(t *testing.T) {
	router, _ := newRouteHarnessCfg(t, nil)
	admin, err := auth.IssueAccessCov(routeHarnessSecret, time.Hour, adminUID, "admin", "", nil, 0, coverage.Coverage{All: true})
	if err != nil {
		t.Fatal(err)
	}
	if rec := send(router, http.MethodPost, "/api/v1/uploads/sign", admin, `{"forwardsFields":true}`); rec.Code != http.StatusServiceUnavailable {
		t.Errorf("no picture service = %d %s, want 503", rec.Code, rec.Body.String())
	}
}
