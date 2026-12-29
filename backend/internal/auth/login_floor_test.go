package auth

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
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

// Each Redis call takes time on a real server, so both refusals make the same number of them.
func TestRefusedSignInMakesTheSameRedisCalls(t *testing.T) {
	calls := map[string][]int{}
	for name, fb := range map[string]*fakeBackend{"known": wrongPasswordFake(), "unknown": unknownEmailFake()} {
		c, mr := miniCache(t)
		h := lhHandler(t, fb, &fakeSink{})
		h.Cache = c
		for range 3 { // the first call of a window costs more than the later ones
			before := mr.CommandCount()
			lhDo(h, lhReq("203.0.113.45", lhBody("ani@b.com")))
			calls[name] = append(calls[name], mr.CommandCount()-before)
		}
	}
	if len(calls["known"]) != 3 || !slices.Equal(calls["known"], calls["unknown"]) {
		t.Errorf("Redis calls of three refusals: known %v, unknown %v, want the same", calls["known"], calls["unknown"])
	}
}

func TestSuccessfulSignInIsNotHeld(t *testing.T) {
	h := lhHandler(t, newFake(), &fakeSink{})
	h.refusedFloor = time.Minute
	if code, d := timedLogin(h, lhReq("203.0.113.41", lhBody("ani@b.com"))); code != http.StatusOK || d > 10*time.Second {
		t.Errorf("%d after %v, want 200 at once", code, d)
	}
}

// The request's context also ends when a client closes only its sending side; it can still read the answer.
func TestRefusedSignInIsHeldForAClientThatStoppedSending(t *testing.T) {
	const floor = 200 * time.Millisecond
	h := lhHandler(t, wrongPasswordFake(), &fakeSink{})
	h.refusedFloor = floor
	req := lhReq("203.0.113.42", lhBody("ani@b.com"))
	ctx, cancel := context.WithCancel(req.Context())
	cancel()
	if code, d := timedLogin(h, req.WithContext(ctx)); code != http.StatusUnauthorized || d < floor {
		t.Errorf("%d after %v, want 401 after at least %v", code, d, floor)
	}
}

// slowBackend takes a while for every check.
type slowBackend struct {
	*fakeBackend
	work time.Duration
}

func (b *slowBackend) Authenticate(ctx context.Context, email, password string) (*User, string, error) {
	time.Sleep(b.work)
	return b.fakeBackend.Authenticate(ctx, email, password)
}

// Work that takes longer than one step waits for the end of the next one, so the time still shows nothing.
func TestRefusedSignInAnswersInFullSteps(t *testing.T) {
	const step, work, extra = 400 * time.Millisecond, 500 * time.Millisecond, 200 * time.Millisecond
	took := map[string]time.Duration{}
	for name, fb := range map[string]*fakeBackend{"known": wrongPasswordFake(), "unknown": unknownEmailFake()} {
		h := lhHandler(t, fb, &fakeSink{})
		h.backend, h.events, h.refusedFloor = &slowBackend{fakeBackend: fb, work: work}, &slowSink{extra: extra}, step
		if _, took[name] = timedLogin(h, lhReq("203.0.113.44", lhBody("ani@b.com"))); took[name] < 2*step {
			t.Errorf("%s: answered after %v, want at least %v", name, took[name], 2*step)
		}
	}
	if diff := (took["unknown"] - took["known"]).Abs(); diff > extra/2 {
		t.Errorf("known %v, unknown %v: the difference shows", took["known"], took["unknown"])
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
