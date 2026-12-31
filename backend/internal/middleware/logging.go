package middleware

import (
	"context"
	"log/slog"
	"net/http"
	"time"

	chimw "github.com/go-chi/chi/v5/middleware"

	"github.com/mandalika/pos-backend/internal/clientip"
)

type requestUserKey struct{}

// requestUser is filled by RequireAuth, which runs further in than the logger and so cannot hand
// the user back through its own context.
type requestUser struct{ id string }

func noteRequestUser(ctx context.Context, id string) {
	if u, ok := ctx.Value(requestUserKey{}).(*requestUser); ok {
		u.id = id
	}
}

// RequestLogger emits one structured line per request: method, path, status,
// byte count, latency, request id, client IP and, when signed in, the user id (never a
// name or an email). Pairs with chi RequestID + ClientIP, which must run before it.
func RequestLogger(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		start := time.Now()
		ww := chimw.NewWrapResponseWriter(w, r.ProtoMajor)
		user := &requestUser{}
		r = r.WithContext(context.WithValue(r.Context(), requestUserKey{}, user))
		// Logged in a defer so a request that ends in a deliberate abort (panic(http.ErrAbortHandler),
		// e.g. a failed streaming export) still gets its access line; the panic keeps propagating.
		defer func() {
			attrs := []any{
				"method", r.Method,
				"path", r.URL.Path,
				"status", ww.Status(),
				"bytes", ww.BytesWritten(),
				"duration_ms", time.Since(start).Milliseconds(),
				"request_id", chimw.GetReqID(r.Context()),
				"ip", clientip.ClientIP(r),
			}
			if user.id != "" {
				attrs = append(attrs, "user", user.id)
			}
			slog.Info("http_request", attrs...)
		}()
		next.ServeHTTP(ww, r)
	})
}
