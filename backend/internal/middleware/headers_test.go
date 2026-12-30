package middleware

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// assertOneHeader fails unless the answer carries exactly one value of the header, the wanted one.
func assertOneHeader(t *testing.T, h http.Header, name, want string) {
	t.Helper()
	if got := h.Values(name); len(got) != 1 || got[0] != want {
		t.Errorf("%s = %q, want exactly %q", name, got, want)
	}
}

// A stream sends its headers with the first flush, so the defaults have to be there before.
func TestResponseDefaultsReachAStreamedCSV(t *testing.T) {
	srv := httptest.NewServer(ResponseDefaults(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/csv")
		_, _ = w.Write([]byte("a,b\n"))
		w.(http.Flusher).Flush()
	})))
	defer srv.Close()
	res, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	assertOneHeader(t, res.Header, "Cache-Control", "no-store")
	assertOneHeader(t, res.Header, "X-Content-Type-Options", "nosniff")
}

func TestResponseDefaultsLetAHandlerDecide(t *testing.T) {
	srv := httptest.NewServer(ResponseDefaults(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "private")
		w.WriteHeader(http.StatusOK)
	})))
	defer srv.Close()
	res, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	assertOneHeader(t, res.Header, "Cache-Control", "private")
	assertOneHeader(t, res.Header, "X-Content-Type-Options", "nosniff")
}
