package auth

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/cache"
	"github.com/mandalika/pos-backend/internal/rules"
)

const oldPW = "S3cret-old-pass"

type fakeOwnStore struct {
	hash      string
	lookupErr error
	changeErr error
	revoked   []string
	changes   []OwnPasswordChange
	onLookup  func() // called by CredentialsByID
}

func (f *fakeOwnStore) CredentialsByID(_ context.Context, id string) (*User, string, error) {
	if f.onLookup != nil {
		f.onLookup()
	}
	if f.lookupErr != nil {
		return nil, "", f.lookupErr
	}
	return &User{ID: id, Email: "Kasir@Outlet.ID", Role: "cashier"}, f.hash, nil
}

func (f *fakeOwnStore) ChangeOwnPassword(_ context.Context, in OwnPasswordChange) ([]string, error) {
	f.changes = append(f.changes, in)
	return f.revoked, f.changeErr
}

func newOwnStore(t *testing.T) *fakeOwnStore {
	t.Helper()
	h, err := rules.HashPassword(oldPW)
	if err != nil {
		t.Fatal(err)
	}
	return &fakeOwnStore{hash: h}
}

func ownHandler(t *testing.T, st *fakeOwnStore, c *cache.Cache) *Handler {
	t.Helper()
	h := sessionHandler(t, newFake(), c)
	h.ownPW = st
	return h
}

func ownRefresh(t *testing.T, h *Handler, uid string) string {
	t.Helper()
	now := time.Now().Truncate(time.Second)
	tok, err := SignRefresh(h.Cfg.RefreshSecret, uid, "kept-jti", now, now.Add(time.Hour))
	if err != nil {
		t.Fatal(err)
	}
	return tok
}

func ownBody(current, next, refresh string) string {
	b, _ := json.Marshal(map[string]string{"currentPassword": current, "newPassword": next, "refresh": refresh})
	return string(b)
}

// changeOwn sends the request as the signed-in targetID from the given address.
func changeOwn(h *Handler, remote, body string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodPost, "/account/password", strings.NewReader(body))
	req.RemoteAddr = remote + ":1000"
	req = req.WithContext(context.WithValue(req.Context(), CtxUserID, targetID))
	rec := httptest.NewRecorder()
	h.ChangeOwnPassword(rec, req)
	return rec
}

func TestChangeOwnPasswordAnswers(t *testing.T) {
	const newPW = "S3cret-new-pass"
	type setup struct {
		current, next, refreshUID, refresh, body string
		store                                    func(*fakeOwnStore)
	}
	cases := []struct {
		name   string
		in     setup
		want   int
		text   string
		writes int
	}{
		{"body over the cap", setup{body: `{"currentPassword":"` + strings.Repeat("a", maxLoginBody) + `"}`}, 413, "request too large", 0},
		{"bad json", setup{body: `{`}, 400, "invalid body", 0},
		{"unknown field", setup{body: `{"email":"x@y.id"}`}, 400, "invalid body", 0},
		{"short new password", setup{next: "short"}, 400, "password must be 8-128 characters", 0},
		{"new equals old", setup{next: oldPW}, 400, "new password must be different", 0},
		{"refresh token unreadable", setup{refresh: "nope"}, 409, "session not recognized, sign in again", 0},
		{"refresh token of another user", setup{refreshUID: actorID}, 409, "session not recognized, sign in again", 0},
		{"user gone", setup{store: func(f *fakeOwnStore) { f.lookupErr = ErrNotFound }}, 404, "not found", 0},
		{"lookup fails", setup{store: func(f *fakeOwnStore) { f.lookupErr = errors.New("db") }}, 500, "password change failed", 0},
		{"wrong current password", setup{current: "S3cret-bad-pass"}, 422, "current password is wrong", 0},
		{"stored value is no hash", setup{store: func(f *fakeOwnStore) { f.hash = "!none" }}, 422, "current password is wrong", 0},
		{"password changed meanwhile", setup{store: func(f *fakeOwnStore) { f.changeErr = ErrCredentialsChanged }}, 409, "session not recognized, sign in again", 1},
		{"session not stored", setup{store: func(f *fakeOwnStore) { f.changeErr = ErrRefreshRejected }}, 409, "session not recognized, sign in again", 1},
		{"store fails", setup{store: func(f *fakeOwnStore) { f.changeErr = errors.New("db") }}, 500, "password change failed", 1},
		{"changed", setup{}, 204, "", 1},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			mc, _ := miniCache(t)
			st := newOwnStore(t)
			h := ownHandler(t, st, mc)
			if c.in.store != nil {
				c.in.store(st)
			}
			or := func(v, def string) string {
				if v != "" {
					return v
				}
				return def
			}
			body := c.in.body
			if body == "" {
				refresh := or(c.in.refresh, ownRefresh(t, h, or(c.in.refreshUID, targetID)))
				body = ownBody(or(c.in.current, oldPW), or(c.in.next, newPW), refresh)
			}
			rec := changeOwn(h, "198.51.100.1", body)
			if rec.Code != c.want || !strings.Contains(rec.Body.String(), c.text) {
				t.Errorf("answer %d %s, want %d %q", rec.Code, rec.Body, c.want, c.text)
			}
			if len(st.changes) != c.writes {
				t.Errorf("store writes = %d, want %d", len(st.changes), c.writes)
			}
			if c.want == 204 {
				got := st.changes[0]
				if got.UserID != targetID || got.VerifiedHash != st.hash || got.KeepJTI != "kept-jti" {
					t.Errorf("change = %+v", got)
				}
				if ok, err := rules.VerifyPassword(newPW, got.NewHash); err != nil || !ok {
					t.Errorf("new hash does not match: ok=%v err=%v", ok, err)
				}
			}
		})
	}
}

func TestChangeOwnPasswordCountsLikeSignIn(t *testing.T) {
	ctx := context.Background()
	const email = "kasir@outlet.id"
	wrong := func(h *Handler) string { return ownBody("S3cret-bad-pass", goodPW, ownRefresh(t, h, targetID)) }
	right := func(h *Handler) string { return ownBody(oldPW, goodPW, ownRefresh(t, h, targetID)) }

	t.Run("failures per account", func(t *testing.T) {
		mc, _ := miniCache(t)
		h := ownHandler(t, newOwnStore(t), mc)
		changeOwn(h, "198.51.100.1", wrong(h))
		if n := mc.Count(ctx, loginEmailKey(email)); n != 1 {
			t.Fatalf("failure count = %d, want 1", n)
		}
		for range loginEmailFailLimit - 1 {
			mc.Incr(ctx, loginEmailKey(email), loginEmailFailWindow)
		}
		rec := changeOwn(h, "198.51.100.2", right(h))
		if rec.Code != 429 || rec.Header().Get("Retry-After") != "900" {
			t.Fatalf("answer %d Retry-After %q, want 429 900", rec.Code, rec.Header().Get("Retry-After"))
		}
		if code := loginFrom(h, "198.51.100.3", email); code != 429 {
			t.Fatalf("sign-in: %d, want 429", code)
		}
	})

	t.Run("attempts per address and account", func(t *testing.T) {
		mc, _ := miniCache(t)
		h := ownHandler(t, newOwnStore(t), mc)
		for i := range loginRateLimit {
			if code := changeOwn(h, "198.51.100.1", wrong(h)).Code; code != 422 {
				t.Fatalf("attempt %d: %d, want 422", i+1, code)
			}
		}
		rec := changeOwn(h, "198.51.100.1", right(h))
		if rec.Code != 429 || rec.Header().Get("Retry-After") != "300" {
			t.Fatalf("answer %d Retry-After %q, want 429 300", rec.Code, rec.Header().Get("Retry-After"))
		}
		if code := loginFrom(h, "198.51.100.1", email); code != 429 {
			t.Fatalf("sign-in from the same address: %d, want 429", code)
		}
	})
}

func TestChangeOwnPasswordDeletesOnlyRevokedMirrors(t *testing.T) {
	mc, mr := miniCache(t)
	st := newOwnStore(t)
	h := ownHandler(t, st, mc)
	for i := range jtiDeleteBatch + 1 {
		st.revoked = append(st.revoked, "gone-"+string(rune('a'+i%26))+strings.Repeat("x", i/26))
	}
	for _, j := range append([]string{"kept-jti", "someone-else"}, st.revoked...) {
		_ = mr.Set("refresh:"+j, targetID)
	}
	rec := changeOwn(h, "198.51.100.1", ownBody(oldPW, goodPW, ownRefresh(t, h, targetID)))
	if rec.Code != 204 {
		t.Fatalf("status %d %s", rec.Code, rec.Body)
	}
	for _, j := range st.revoked {
		if mr.Exists("refresh:" + j) {
			t.Fatalf("mirror of revoked %s is left", j)
		}
	}
	if !mr.Exists("refresh:kept-jti") || !mr.Exists("refresh:someone-else") {
		t.Fatal("a mirror that was not revoked is gone")
	}
	if mr.Exists("refresh_revoked_before:" + targetID) {
		t.Fatal("the reset marker was written: it would end the kept session")
	}
}

func TestChangeOwnPasswordLogsNoSecrets(t *testing.T) {
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, nil)))
	t.Cleanup(func() { slog.SetDefault(prev) })

	mc, _ := miniCache(t)
	st := newOwnStore(t)
	h := ownHandler(t, st, mc)
	refresh := ownRefresh(t, h, targetID)
	changeOwn(h, "198.51.100.1", ownBody("S3cret-bad-pass", goodPW, refresh))
	changeOwn(h, "198.51.100.1", ownBody(oldPW, goodPW, refresh))

	out := buf.String()
	for _, want := range []string{"own_password_change_refused", "own_password_changed", targetID} {
		if !strings.Contains(out, want) {
			t.Errorf("log lacks %q: %s", want, out)
		}
	}
	for _, secret := range []string{oldPW, goodPW, "S3cret-bad-pass", refresh, st.hash, st.changes[0].NewHash, "Kasir@Outlet.ID", "kasir@outlet.id"} {
		if strings.Contains(out, secret) {
			t.Errorf("log holds %q", secret)
		}
	}
}
