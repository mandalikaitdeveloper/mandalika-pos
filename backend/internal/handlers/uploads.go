package handlers

import (
	"log/slog"
	"net/http"
	"slices"
	"strings"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/httpx"
	"github.com/mandalika/pos-backend/internal/uploads"
)

// SignUpload gives a permit for one of the folders in use. Each folder needs the
// permission of the page that saves the picture, so the check is here and not on the route.
func (h *Handlers) SignUpload(w http.ResponseWriter, r *http.Request) {
	perms := uploads.Permissions()
	if !slices.ContainsFunc(perms, func(p string) bool { return auth.HasPermission(r.Context(), p) }) {
		httpx.Err(w, http.StatusForbidden, "missing permission: "+strings.Join(perms, " or "))
		return
	}
	var body api.UploadSignRequest
	if err := decodeOptionalBody(r, &body); err != nil {
		writeDecodeErr(w, err)
		return
	}
	folder := uploads.DefaultFolder
	if body.Folder != nil && *body.Folder != "" {
		folder = *body.Folder
	}
	perm, ok := uploads.PermissionFor(folder)
	if !ok {
		httpx.Err(w, http.StatusBadRequest, "unknown upload folder")
		return
	}
	if !auth.HasPermission(r.Context(), perm) {
		httpx.Err(w, http.StatusForbidden, "missing permission: "+perm)
		return
	}
	forwards := body.ForwardsFields != nil && *body.ForwardsFields
	sig, err := h.Signer.Sign(folder, forwards)
	if err != nil {
		writeErr(w, r, http.StatusServiceUnavailable, err)
		return
	}
	if !forwards {
		slog.Info("upload permit without fields", "folder", folder)
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": sig})
}
