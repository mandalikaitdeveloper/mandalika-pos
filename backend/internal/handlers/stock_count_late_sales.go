package handlers

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/httpx"
)

// OpenLateSaleCount is the number of count lines with a late sale still to look at.
func (h *Handlers) OpenLateSaleCount(w http.ResponseWriter, r *http.Request) {
	n, err := h.Repo.OpenLateSaleCount(r.Context(), countScope(r))
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int{"openCount": n})
}

// RecountLateSales starts a count of just the marked lines of a completed count.
func (h *Handlers) RecountLateSales(w http.ResponseWriter, r *http.Request) {
	countID := chi.URLParam(r, "id")
	if _, err := uuid.Parse(countID); err != nil {
		httpx.Err(w, http.StatusNotFound, "not found")
		return
	}
	c, _ := h.caller(r)
	id, err := h.Write.RecountLateSales(r.Context(), countID, c.outletID, c.userID)
	if countConflict(w, r, err) || h.mutationFailed(w, r, err) {
		return
	}
	h.invalidate(r)
	writeJSON(w, http.StatusCreated, map[string]any{"data": map[string]string{"id": id}})
}

// CloseLateSales closes marks of one count with a reason.
func (h *Handlers) CloseLateSales(w http.ResponseWriter, r *http.Request) {
	countID := chi.URLParam(r, "id")
	if _, err := uuid.Parse(countID); err != nil {
		httpx.Err(w, http.StatusNotFound, "not found")
		return
	}
	body, ok := decodeWrite[struct {
		MovementIDs []string `json:"movementIds"`
		Note        string   `json:"note"`
	}](w, r)
	if !ok {
		return
	}
	c, _ := h.caller(r)
	h.mutated(w, r, h.Write.CloseLateSales(r.Context(), countID, c.outletID, c.userID, body.MovementIDs, body.Note))
}

// CountReadiness lists what to check before counting the active outlet, or the warehouse named by
// warehouseId. Advisory only.
func (h *Handlers) CountReadiness(w http.ResponseWriter, r *http.Request) {
	if warehouseID := r.URL.Query().Get("warehouseId"); warehouseID != "" {
		h.warehouseCountReadiness(w, r, warehouseID)
		return
	}
	outletID := ctxOutlet(r)
	if outletID == "" {
		httpx.Err(w, http.StatusBadRequest, "tidak ada outlet aktif")
		return
	}
	v, err := h.Repo.CountReadiness(r.Context(), outletID, time.Now())
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, api.CountReadinessResponse{Data: v})
}

// warehouseCountReadiness needs the access of the warehouse count itself.
func (h *Handlers) warehouseCountReadiness(w http.ResponseWriter, r *http.Request, warehouseID string) {
	if !warehouseCountAccess(r) {
		httpx.Err(w, http.StatusForbidden, msgLocationOutOfScope)
		return
	}
	if _, err := uuid.Parse(warehouseID); err != nil {
		httpx.Err(w, http.StatusBadRequest, "warehouseId tidak valid")
		return
	}
	v, err := h.Repo.WarehouseCountReadiness(r.Context(), warehouseID)
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, api.CountReadinessResponse{Data: v})
}
