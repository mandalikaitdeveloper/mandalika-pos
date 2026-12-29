package auth

import (
	"net/http"
	"strconv"

	"github.com/mandalika/pos-backend/internal/httpx"
	"github.com/mandalika/pos-backend/internal/rules"
)

// PasswordBusy answers rules.ErrPasswordBusy: 503 with the pause before the next try.
func PasswordBusy(w http.ResponseWriter) {
	w.Header().Set("Retry-After", strconv.Itoa(rules.PasswordBusyRetryAfterSeconds))
	httpx.Err(w, http.StatusServiceUnavailable, rules.ErrPasswordBusy.Error())
}
