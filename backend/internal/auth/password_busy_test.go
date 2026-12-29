package auth

import (
	"net/http"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/rules"
)

const busyBody = `{"data":null,"error":"Server sedang sibuk. Coba lagi sebentar."}` + "\n"

func wantBusy(t *testing.T, code int, h http.Header, body string) {
	t.Helper()
	if code != http.StatusServiceUnavailable || body != busyBody || h.Get("Retry-After") != "5" {
		t.Fatalf("%d %q Retry-After=%q, want 503, the busy text and 5", code, body, h.Get("Retry-After"))
	}
}

func TestLoginWhenPasswordWorkIsBusy(t *testing.T) {
	fb := newFake()
	fb.user, fb.authErr = nil, rules.ErrPasswordBusy
	sink := &fakeSink{}
	h := lhHandler(t, fb, sink)
	rec := lhDo(h, lhReq("198.51.100.20", lhBody("ani@b.com")))
	wantBusy(t, rec.Code, rec.Header(), rec.Body.String())
	if ev := sink.only(t); ev.Reason != ReasonServerError {
		t.Errorf("event %+v, want a server error", ev)
	}
	if n := h.Cache.Count(t.Context(), loginEmailKey("ani@b.com")); n != 0 {
		t.Errorf("failed sign-ins counted = %d, want 0", n)
	}
}

func TestChangeOwnPasswordWhenPasswordWorkIsBusy(t *testing.T) {
	st := newOwnStore(t)
	c, _ := miniCache(t)
	h := ownHandler(t, st, c)
	defer rules.HoldPasswordSlots(50 * time.Millisecond)()
	rec := changeOwn(h, "198.51.100.21", ownBody(oldPW, "S3cret-new-pass", ownRefresh(t, h, targetID)))
	wantBusy(t, rec.Code, rec.Header(), rec.Body.String())
	if len(st.changes) != 0 {
		t.Errorf("store writes = %d, want 0", len(st.changes))
	}
	if n := c.Count(t.Context(), loginEmailKey("Kasir@Outlet.ID")); n != 0 {
		t.Errorf("failed sign-ins counted = %d, want 0", n)
	}
}

// The old password was checked, and no slot is free for the hash of the new one.
func TestChangeOwnPasswordWhenTheNewHashIsBusy(t *testing.T) {
	st := newOwnStore(t)
	c, _ := miniCache(t)
	h := ownHandler(t, st, c)
	h.hashNewPW = func(string) (string, error) { return "", rules.ErrPasswordBusy }
	rec := changeOwn(h, "198.51.100.22", ownBody(oldPW, "S3cret-new-pass", ownRefresh(t, h, targetID)))
	wantBusy(t, rec.Code, rec.Header(), rec.Body.String())
	if len(st.changes) != 0 {
		t.Errorf("store writes = %d, want 0", len(st.changes))
	}
	if n := c.Count(t.Context(), loginEmailKey("Kasir@Outlet.ID")); n != 0 {
		t.Errorf("failed sign-ins counted = %d, want 0", n)
	}
}

func TestAdminResetPasswordWhenPasswordWorkIsBusy(t *testing.T) {
	st := &fakeResetStore{}
	_, _, router := newResetHarness(t, st)
	defer rules.HoldPasswordSlots(50 * time.Millisecond)()
	rec := doReset(router, targetID, pwBody(goodPW))
	wantBusy(t, rec.Code, rec.Header(), rec.Body.String())
	if st.gotHash != "" {
		t.Error("the store was written")
	}
}
