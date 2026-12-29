package auth

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mandalika/pos-backend/internal/cache"
	"github.com/mandalika/pos-backend/internal/clientip"
)

// closingBackend ends the request's context during the password check, as a client does that closes
// its sending side at that moment. Such a client still reads the answer.
type closingBackend struct {
	*fakeBackend
	stop context.CancelFunc
}

func (b *closingBackend) Authenticate(ctx context.Context, email, password string) (*User, string, error) {
	b.stop()
	return b.fakeBackend.Authenticate(ctx, email, password)
}

func TestWrongPasswordCountsWhenTheClientStopsSending(t *testing.T) {
	c, _ := miniCache(t)
	h := lhHandler(t, wrongPasswordFake(), &fakeSink{})
	req := lhReq("203.0.113.46", lhBody("ani@b.com"))
	ctx, stop := context.WithCancel(req.Context())
	h.Cache, h.backend = c, &closingBackend{fakeBackend: wrongPasswordFake(), stop: stop}
	if rec := lhDo(h, req.WithContext(ctx)); rec.Code != http.StatusUnauthorized {
		t.Fatalf("status %d, want 401", rec.Code)
	}
	if n := c.Count(t.Context(), loginEmailKey("ani@b.com")); n != 1 {
		t.Errorf("failed sign-ins counted in Redis = %d, want 1", n)
	}
}

func TestWrongOldPasswordCountsWhenTheClientStopsSending(t *testing.T) {
	st := newOwnStore(t)
	c, _ := miniCache(t)
	h := ownHandler(t, st, c)
	req := httptest.NewRequest(http.MethodPost, "/account/password",
		strings.NewReader(ownBody("not-the-old-one", "S3cret-new-pass", ownRefresh(t, h, targetID))))
	ctx, stop := context.WithCancel(context.WithValue(req.Context(), CtxUserID, targetID))
	st.onLookup = stop
	rec := httptest.NewRecorder()
	h.ChangeOwnPassword(rec, req.WithContext(ctx))
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status %d %s, want 422", rec.Code, rec.Body.String())
	}
	if n := c.Count(t.Context(), loginEmailKey("Kasir@Outlet.ID")); n != 1 {
		t.Errorf("failed attempts counted in Redis = %d, want 1", n)
	}
}

func TestSignInTryCountsWhenTheClientHasStoppedSending(t *testing.T) {
	c, _ := miniCache(t)
	h := lhHandler(t, wrongPasswordFake(), &fakeSink{})
	h.Cache = c
	req := lhReq("203.0.113.47", lhBody("ani@b.com"))
	ctx, stop := context.WithCancel(req.Context())
	stop()
	lhDo(h, req.WithContext(ctx))
	key := "rl:login:" + loginRateKey(clientip.ClientIPBucket(req), "ani@b.com")
	if n := c.Count(t.Context(), key); n != 1 {
		t.Errorf("tries counted in Redis for this address and email = %d, want 1", n)
	}
}

// lockAccount brings the account's failures in Redis to the limit.
func lockAccount(t *testing.T, c *cache.Cache, email string) {
	t.Helper()
	for range loginEmailFailLimit {
		c.Incr(t.Context(), loginEmailKey(email), loginEmailFailWindow)
	}
}

func TestLockHoldsWhenTheClientHasStoppedSending(t *testing.T) {
	t.Run("sign-in", func(t *testing.T) {
		c, _ := miniCache(t)
		lockAccount(t, c, "ani@b.com")
		h := lhHandler(t, newFake(), &fakeSink{})
		h.Cache = c
		req := lhReq("203.0.113.48", lhBody("ani@b.com"))
		ctx, stop := context.WithCancel(req.Context())
		stop()
		if rec := lhDo(h, req.WithContext(ctx)); rec.Code != http.StatusTooManyRequests {
			t.Errorf("status %d, want 429", rec.Code)
		}
	})
	t.Run("own password", func(t *testing.T) {
		c, _ := miniCache(t)
		lockAccount(t, c, "Kasir@Outlet.ID")
		st := newOwnStore(t)
		h := ownHandler(t, st, c)
		req := httptest.NewRequest(http.MethodPost, "/account/password",
			strings.NewReader(ownBody(oldPW, "S3cret-new-pass", ownRefresh(t, h, targetID))))
		ctx, stop := context.WithCancel(context.WithValue(req.Context(), CtxUserID, targetID))
		st.onLookup = stop
		rec := httptest.NewRecorder()
		h.ChangeOwnPassword(rec, req.WithContext(ctx))
		if rec.Code != http.StatusTooManyRequests || len(st.changes) != 0 {
			t.Errorf("status %d, %d changes, want 429 and none", rec.Code, len(st.changes))
		}
	})
}
