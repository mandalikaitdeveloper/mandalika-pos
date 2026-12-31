package server

import (
	"net/http"
	"testing"
	"time"
)

// Sign-in has a per-address limit of its own; renewal and sign-out share a wider one. Every request
// here is answered before any DB access.

const (
	loginPath   = "/api/v1/auth/login"
	refreshPath = "/api/v1/auth/refresh"
	logoutPath  = "/api/v1/auth/logout"
	// badLogin does not parse, so a sign-in that passes the limiter answers 400.
	badLogin   = `{`
	badRefresh = `{"refresh":"x"}`
)

// freshWindow keeps a count from straddling two windows of the limiter, which are wall-clock minutes.
func freshWindow() {
	if left := time.Until(time.Now().Truncate(time.Minute).Add(time.Minute)); left < 5*time.Second {
		time.Sleep(left)
	}
}

// postTimes sends n requests and fails unless every one answers want.
func postTimes(t *testing.T, router http.Handler, n int, path, body string, want int) {
	t.Helper()
	for i := range n {
		if rec := send(router, http.MethodPost, path, "", body); rec.Code != want {
			t.Fatalf("%s call %d of %d: status %d want %d body=%s", path, i+1, n, rec.Code, want, rec.Body)
		}
	}
}

func TestRenewalAndSignOutDoNotUseUpTheSignInLimit(t *testing.T) {
	router, _ := newRouteHarness(t)
	freshWindow()
	postTimes(t, router, 11, refreshPath, badRefresh, http.StatusUnauthorized)
	postTimes(t, router, 11, logoutPath, `{}`, http.StatusOK)
	postTimes(t, router, 10, loginPath, badLogin, http.StatusBadRequest)
	postTimes(t, router, 1, loginPath, badLogin, http.StatusTooManyRequests)
}

func TestRenewalAndSignOutShareTheirOwnLimit(t *testing.T) {
	router, _ := newRouteHarness(t)
	freshWindow()
	// The sign-in limit is used up; renewal and sign-out still have all of theirs.
	postTimes(t, router, 10, loginPath, badLogin, http.StatusBadRequest)
	postTimes(t, router, 1, loginPath, badLogin, http.StatusTooManyRequests)
	postTimes(t, router, 100, refreshPath, badRefresh, http.StatusUnauthorized)
	postTimes(t, router, 20, logoutPath, `{}`, http.StatusOK)
	postTimes(t, router, 1, refreshPath, badRefresh, http.StatusTooManyRequests)
	postTimes(t, router, 1, logoutPath, `{}`, http.StatusTooManyRequests)
	// The count is theirs alone: a tablet's update check, which allows as many, still has all of its own.
	postTimes(t, router, 1, "/api/v1/ota/check", `{`, http.StatusOK)
}
