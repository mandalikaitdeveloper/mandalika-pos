package auth

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/mandalika/pos-backend/internal/config"
)

// slowSink takes longer to record a failure that matched no account.
type slowSink struct {
	fakeSink
	extra time.Duration
}

func (s *slowSink) RecordLoginEvent(ctx context.Context, ev LoginEvent) error {
	if !ev.Success && ev.UserID == "" {
		time.Sleep(s.extra)
	}
	return s.fakeSink.RecordLoginEvent(ctx, ev)
}

func unknownEmailFake() *fakeBackend {
	fb := newFake()
	fb.user, fb.authErr = nil, ErrNotFound
	return fb
}

func timedLogin(h *Handler, req *http.Request) (int, time.Duration) {
	rec := httptest.NewRecorder()
	start := time.Now()
	h.Login(rec, req)
	return rec.Code, time.Since(start)
}

// A known and an unknown email leave different work behind (the history row and its caps). The time
// of the answer must not show which one it was.
func TestRefusedSignInAnswersAfterAFixedTime(t *testing.T) {
	const floor, extra = 400 * time.Millisecond, 200 * time.Millisecond
	took := map[string]time.Duration{}
	for name, fb := range map[string]*fakeBackend{"known": wrongPasswordFake(), "unknown": unknownEmailFake()} {
		sink := &slowSink{extra: extra}
		h := lhHandler(t, fb, &sink.fakeSink)
		h.events, h.refusedFloor = sink, floor
		code, d := timedLogin(h, lhReq("203.0.113.40", lhBody("ani@b.com")))
		if code != http.StatusUnauthorized || d < floor {
			t.Errorf("%s: %d after %v, want 401 after at least %v", name, code, d, floor)
		}
		sink.only(t) // the row is written before the answer goes out
		took[name] = d
	}
	if diff := (took["unknown"] - took["known"]).Abs(); diff > extra/2 {
		t.Errorf("known %v, unknown %v: the difference shows", took["known"], took["unknown"])
	}
}

func TestSuccessfulSignInIsNotHeld(t *testing.T) {
	h := lhHandler(t, newFake(), &fakeSink{})
	h.refusedFloor = time.Minute
	if code, d := timedLogin(h, lhReq("203.0.113.41", lhBody("ani@b.com"))); code != http.StatusOK || d > 10*time.Second {
		t.Errorf("%d after %v, want 200 at once", code, d)
	}
}

func TestRefusedSignInIsNotHeldForAClientThatLeft(t *testing.T) {
	h := lhHandler(t, wrongPasswordFake(), &fakeSink{})
	h.refusedFloor = time.Minute
	req := lhReq("203.0.113.42", lhBody("ani@b.com"))
	ctx, cancel := context.WithTimeout(req.Context(), 50*time.Millisecond)
	defer cancel()
	if _, d := timedLogin(h, req.WithContext(ctx)); d > 10*time.Second {
		t.Errorf("answered after %v, want as soon as the client left", d)
	}
}

// lateBody hands out its bytes only after a pause, as a client can that sends its body slowly.
type lateBody struct {
	io.Reader
	pause time.Duration
	sent  *time.Time
}

func (b *lateBody) Read(p []byte) (int, error) {
	if b.sent.IsZero() {
		time.Sleep(b.pause)
		*b.sent = time.Now()
	}
	return b.Reader.Read(p)
}

// The time counts from the whole request, so a slow body cannot use it up.
func TestRefusedSignInCountsFromTheWholeRequest(t *testing.T) {
	const floor = 200 * time.Millisecond
	h := lhHandler(t, unknownEmailFake(), &fakeSink{})
	h.refusedFloor = floor
	var sent time.Time
	req := lhReq("203.0.113.43", "")
	req.Body = io.NopCloser(&lateBody{Reader: strings.NewReader(lhBody("x@y.id")), pause: 2 * floor, sent: &sent})
	code, _ := timedLogin(h, req)
	if d := time.Since(sent); code != http.StatusUnauthorized || d < floor {
		t.Errorf("%d, %v after the body, want 401 after at least %v", code, d, floor)
	}
}

func TestNewHandlerHoldsRefusedSignIns(t *testing.T) {
	h := NewHandler(&config.Config{}, nil, nil)
	if h.refusedFloor != loginRefusedFloor || loginRefusedFloor < 400*time.Millisecond || loginRefusedFloor > time.Second {
		t.Errorf("floor = %v (constant %v), want the constant, 0.4 to 1 s", h.refusedFloor, loginRefusedFloor)
	}
}
