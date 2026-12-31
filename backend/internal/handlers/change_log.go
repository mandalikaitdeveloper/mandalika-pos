package handlers

import (
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/httpx"
	"github.com/mandalika/pos-backend/internal/read"
)

const (
	changeLogMaxType = 40
	changeLogMaxQ    = 100
)

// ChangeLog is GET /change-log (admin only, by the route): Riwayat Perubahan.
func (h *Handlers) ChangeLog(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	f := read.ChangeLogFilter{Type: q.Get("type"), Q: strings.TrimSpace(q.Get("q"))}
	if utf8.RuneCountInString(f.Type) > changeLogMaxType || utf8.RuneCountInString(f.Q) > changeLogMaxQ {
		httpx.Err(w, http.StatusBadRequest, "Filter tidak valid.")
		return
	}
	var ok1, ok2 bool
	f.From, ok1 = xoParseBound(q.Get("from"), false)
	f.To, ok2 = xoParseBound(q.Get("to"), true)
	if !ok1 || !ok2 {
		httpx.Err(w, http.StatusBadRequest, "Tanggal tidak valid.")
		return
	}
	p, l := pageLimit(r)
	rows, total, err := h.Repo.ChangeLog(r.Context(), f, p, l)
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	if rows == nil {
		rows = []api.ChangeLogEntry{}
	}
	writeJSON(w, http.StatusOK, api.ChangeLogListResponse{Data: rows, Meta: meta(total, p, l)})
}
