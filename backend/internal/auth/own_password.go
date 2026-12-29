package auth

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strconv"

	chimw "github.com/go-chi/chi/v5/middleware"

	"github.com/mandalika/pos-backend/internal/clientip"
	"github.com/mandalika/pos-backend/internal/coverage"
	"github.com/mandalika/pos-backend/internal/httpx"
	"github.com/mandalika/pos-backend/internal/rules"
)

// OwnPasswordChange is a user's change of their own password. VerifiedHash is the stored hash the old
// password was checked against, and KeepJTI a refresh token of the session that stays signed in.
type OwnPasswordChange struct{ UserID, VerifiedHash, NewHash, KeepJTI string }

// ownPasswordStore is the Postgres surface ChangeOwnPassword needs (faked in tests).
type ownPasswordStore interface {
	CredentialsByID(ctx context.Context, id string) (*User, string, error)
	ChangeOwnPassword(ctx context.Context, in OwnPasswordChange) (revoked []string, err error)
}

// CredentialsByID returns the user and the stored password hash. ErrNotFound when the user is gone.
func (s *Store) CredentialsByID(ctx context.Context, id string) (*User, string, error) {
	var hash string
	u, err := scanUser(ctx, s.Pool, s.Pool.QueryRow(ctx,
		`SELECT u.id, u.email, u.display_name, u.role, u.outlet_id, u.photo_url, u.perm_version, `+coverage.SelectCols+`, u.password_hash
		   FROM users u WHERE u.id = $1`, id), &hash)
	if err != nil {
		return nil, "", err
	}
	return u, hash, nil
}

type ownPasswordReq struct {
	CurrentPassword string `json:"currentPassword"`
	NewPassword     string `json:"newPassword"`
	Refresh         string `json:"refresh"`
}

func (h *Handler) ownPasswordStore() ownPasswordStore {
	if h.ownPW != nil {
		return h.ownPW
	}
	return h.Store
}

func (h *Handler) hashNewPassword(password string) (string, error) {
	if h.hashNewPW != nil {
		return h.hashNewPW(password)
	}
	return rules.HashPassword(password)
}

// sessionNotRecognized is the 409 text: the session to keep cannot be told apart, so nothing changed.
const sessionNotRecognized = "session not recognized, sign in again"

// ChangeOwnPassword handles POST /account/password (any signed-in user).
//
// It never answers 401: clients take that as an expired access token and send the request again. The
// old password is counted by the sign-in's limits, under the email stored for the user. On success the
// user's other sessions end and the one holding the sent refresh token stays.
func (h *Handler) ChangeOwnPassword(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	var req ownPasswordReq
	r.Body = http.MaxBytesReader(w, r.Body, maxLoginBody)
	if err := httpx.Decode(r, &req); err != nil {
		var tooBig *http.MaxBytesError
		if errors.As(err, &tooBig) {
			httpx.Err(w, http.StatusRequestEntityTooLarge, "request too large")
			return
		}
		httpx.Err(w, http.StatusBadRequest, "invalid body")
		return
	}
	if err := rules.ValidatePassword(req.NewPassword); err != nil {
		httpx.Err(w, http.StatusBadRequest, err.Error())
		return
	}
	if req.NewPassword == req.CurrentPassword {
		httpx.Err(w, http.StatusBadRequest, "new password must be different")
		return
	}
	uid, _ := ctx.Value(CtxUserID).(string)
	rc, err := ParseRefresh(h.Cfg.RefreshSecret, req.Refresh)
	if err != nil || rc.UserID != uid {
		httpx.Err(w, http.StatusConflict, sessionNotRecognized)
		return
	}
	st := h.ownPasswordStore()
	u, stored, err := st.CredentialsByID(ctx, uid)
	if errors.Is(err, ErrNotFound) {
		httpx.Err(w, http.StatusNotFound, "not found")
		return
	}
	if err != nil {
		slog.Error("own_password_change_failed", "stage", "lookup", "err", err, "user", uid)
		httpx.Err(w, http.StatusInternalServerError, "password change failed")
		return
	}
	ip := clientip.ClientIPBucket(r)
	if limited, _ := h.loginRateCount(ctx, loginRateKey(ip, u.Email)); limited {
		w.Header().Set("Retry-After", strconv.Itoa(int(loginRateWindow.Seconds())))
		httpx.Err(w, http.StatusTooManyRequests, "too many attempts, try later")
		return
	}
	emailKey := loginEmailKey(u.Email)
	if emailCapReached(h.Cache.Count(ctx, emailKey)) {
		w.Header().Set("Retry-After", strconv.Itoa(int(loginEmailFailWindow.Seconds())))
		httpx.Err(w, http.StatusTooManyRequests, "too many attempts, try later")
		return
	}
	ok, err := rules.VerifyPassword(req.CurrentPassword, stored)
	if errors.Is(err, rules.ErrPasswordBusy) {
		PasswordBusy(w)
		return
	}
	if err != nil || !ok {
		h.Cache.Incr(ctx, emailKey, loginEmailFailWindow)
		slog.Warn("own_password_change_refused", "user", uid, "ip", ip)
		httpx.Err(w, http.StatusUnprocessableEntity, "current password is wrong")
		return
	}
	hash, err := h.hashNewPassword(req.NewPassword)
	if errors.Is(err, rules.ErrPasswordBusy) {
		PasswordBusy(w)
		return
	}
	if err != nil {
		slog.Error("own_password_change_failed", "stage", "hash", "user", uid)
		httpx.Err(w, http.StatusInternalServerError, "password change failed")
		return
	}
	revoked, err := st.ChangeOwnPassword(ctx, OwnPasswordChange{UserID: uid, VerifiedHash: stored, NewHash: hash, KeepJTI: rc.ID})
	if errors.Is(err, ErrCredentialsChanged) || errors.Is(err, ErrRefreshRejected) {
		httpx.Err(w, http.StatusConflict, sessionNotRecognized)
		return
	}
	if err != nil {
		slog.Error("own_password_change_failed", "stage", "tx", "err", err, "user", uid)
		httpx.Err(w, http.StatusInternalServerError, "password change failed")
		return
	}
	// Postgres is the authority; the Redis keys are only the rollback mirror.
	for start := 0; start < len(revoked); start += jtiDeleteBatch {
		end := min(start+jtiDeleteBatch, len(revoked))
		keys := make([]string, 0, end-start)
		for _, j := range revoked[start:end] {
			keys = append(keys, "refresh:"+j)
		}
		if err := h.Cache.DelE(ctx, keys...); err != nil {
			slog.Warn("refresh_mirror_failed", "op", "del", "user", uid, "err", err)
		}
	}
	slog.Info("own_password_changed",
		"user", uid, "sessions_revoked", len(revoked), "request_id", chimw.GetReqID(ctx), "ip", ip)
	w.WriteHeader(http.StatusNoContent)
}
