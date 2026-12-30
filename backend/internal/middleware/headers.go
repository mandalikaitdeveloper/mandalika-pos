package middleware

import "net/http"

// ResponseDefaults sets the headers every answer carries: clients keep no copy and take the
// declared content type as it is. A handler that sets its own value replaces the default.
func ResponseDefaults(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cache-Control", "no-store")
		h.Set("X-Content-Type-Options", "nosniff")
		next.ServeHTTP(w, r)
	})
}
