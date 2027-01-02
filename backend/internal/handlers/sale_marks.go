package handlers

import (
	"log/slog"
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/httpx"
)

const saleMarksBodyMax = 16 << 10

// CheckSaleMarks: POST /orders/{id}/marks/check, mw.RequireSaleChecker. The outlet comes from scope(r) only, as for
// the list and the number of open marks.
func (h *Handlers) CheckSaleMarks(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, saleMarksBodyMax)
	var body struct {
		Note string `json:"note"`
	}
	if err := httpx.Decode(r, &body); err != nil {
		writeDecodeErr(w, err)
		return
	}
	uid, _ := r.Context().Value(auth.CtxUserID).(string)
	err := h.Write.CheckSaleMarks(r.Context(), chi.URLParam(r, "id"), scope(r).OutletID, uid, body.Note)
	if err != nil && inventoryErr(r)(w, err) {
		return
	}
	h.mutated(w, r, err)
}

// OpenSaleMarkCount: GET /order-marks/open-count, mw.RequireSaleChecker (badge).
func (h *Handlers) OpenSaleMarkCount(w http.ResponseWriter, r *http.Request) {
	n, err := h.Repo.OpenSaleMarkCount(r.Context(), scope(r))
	if err != nil {
		slog.Error("open sale mark count failed", "err", err)
		httpx.Err(w, http.StatusInternalServerError, "gagal memuat jumlah tanda yang belum dicek")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"openCount": n})
}
