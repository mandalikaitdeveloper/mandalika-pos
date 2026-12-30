package handlers

import (
	"net/http"

	"github.com/mandalika/pos-backend/internal/httpx"
	"github.com/mandalika/pos-backend/internal/uploads"
)

func (h *Handlers) SignUpload(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Folder string `json:"folder"`
	}
	_ = httpx.DecodeLoose(r, &body)
	folder := body.Folder
	if folder == "" {
		folder = uploads.DefaultFolder
	}
	sig, err := h.Signer.Sign(folder, false)
	if err != nil {
		writeErr(w, r, http.StatusServiceUnavailable, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": sig})
}
