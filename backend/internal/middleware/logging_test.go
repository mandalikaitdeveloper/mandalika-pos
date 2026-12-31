package middleware

import (
	"bytes"
	"encoding/json"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/changelog"
)

// logged runs one request through RequestLogger and RequireAuth and returns its access line.
func logged(t *testing.T, token, outletHeader string, opts ...AuthOption) (int, map[string]any) {
	t.Helper()
	var buf bytes.Buffer
	before := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	defer slog.SetDefault(before)

	h := RequestLogger(RequireAuth(revCfg(), opts...)(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	})))
	req := httptest.NewRequest(http.MethodGet, "/x", nil)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	if outletHeader != "" {
		req.Header.Set("X-Outlet-Id", outletHeader)
	}
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	var line map[string]any
	// The access line is the last one: a refusal may log its own before it.
	all := bytes.Split(bytes.TrimSpace(buf.Bytes()), []byte("\n"))
	if err := json.Unmarshal(all[len(all)-1], &line); err != nil {
		t.Fatalf("access line %q: %v", buf.String(), err)
	}
	return rec.Code, line
}

func TestRequestLogNamesTheUser(t *testing.T) {
	tok, err := auth.IssueAccess(revCfg().AccessSecret, time.Minute, "u-1", "cashier",
		"11111111-1111-1111-1111-111111111111", nil)
	if err != nil {
		t.Fatal(err)
	}
	for name, c := range map[string]struct {
		token, outlet string
		status        int
		user          any
	}{
		"signed in":      {tok, "", 200, "u-1"},
		"outlet refused": {tok, "22222222-2222-2222-2222-222222222222", 403, "u-1"},
		"no token":       {"", "", 401, nil},
	} {
		status, line := logged(t, c.token, c.outlet)
		if status != c.status || line["user"] != c.user {
			t.Errorf("%s: status %d user %v, want %d %v", name, status, line["user"], c.status, c.user)
		}
		for key := range line {
			if strings.Contains(key, "name") || strings.Contains(key, "email") {
				t.Errorf("%s: the line has %q", name, key)
			}
		}
	}
}

// A token from before a change of rights is refused, and the line still says whose it was.
func TestRequestLogNamesTheUserOfAStaleToken(t *testing.T) {
	tok, err := auth.IssueAccessV(revCfg().AccessSecret, time.Minute, "u-1", "cashier", "", nil, 3)
	if err != nil {
		t.Fatal(err)
	}
	status, line := logged(t, tok, "", WithRevocation(&fakeRevocation{v: 4, exists: true}))
	if status != 401 || line["user"] != "u-1" {
		t.Errorf("status %d user %v, want 401 u-1", status, line["user"])
	}
}

func TestRequireAuthSetsActor(t *testing.T) {
	tok, err := auth.IssueAccess(revCfg().AccessSecret, time.Minute, "u-1", "admin", "", nil)
	if err != nil {
		t.Fatal(err)
	}
	var actor string
	h := RequireAuth(revCfg())(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		actor = changelog.ActorFrom(r.Context())
	}))
	req := httptest.NewRequest(http.MethodGet, "/x", nil)
	req.Header.Set("Authorization", "Bearer "+tok)
	h.ServeHTTP(httptest.NewRecorder(), req)
	if actor != "u-1" {
		t.Fatalf("actor = %q", actor)
	}
}
