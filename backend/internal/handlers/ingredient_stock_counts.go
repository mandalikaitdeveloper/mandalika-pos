package handlers

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/httpx"
	"github.com/mandalika/pos-backend/internal/write"
)

func (h *Handlers) IngredientStockCounts(w http.ResponseWriter, r *http.Request) {
	p, l := pageLimit(r)
	rows, total, err := h.Repo.IngredientStockCounts(r.Context(), outletLimit(r), p, l)
	if err != nil {
		writeErr(w, r, 500, err)
		return
	}
	writeJSON(w, http.StatusOK, api.IngredientStockCountListResponse{Data: rows, Meta: *meta(total, p, l)})
}

// ingredientCountAllowed loads the location of an existing count and answers 404 or 403 itself.
func (h *Handlers) ingredientCountAllowed(w http.ResponseWriter, r *http.Request) bool {
	kind, locID, err := h.Repo.IngredientStockCountLocation(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, r, 0, err)
		return false
	}
	if !locationInScope(r, kind, locID) {
		httpx.Err(w, http.StatusForbidden, msgLocationOutOfScope)
		return false
	}
	return true
}

func (h *Handlers) IngredientStockCount(w http.ResponseWriter, r *http.Request) {
	if !h.ingredientCountAllowed(w, r) {
		return
	}
	sc, err := h.Repo.IngredientStockCount(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, r, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, api.IngredientStockCountResponse{Data: sc})
}

func (h *Handlers) CreateIngredientStockCount(w http.ResponseWriter, r *http.Request) {
	// Body: {name, location:{kind,id}, plannedDate?, notes?}
	type ingredientStockCountInput struct {
		Name        string            `json:"name"`
		Location    write.TransferLoc `json:"location"`
		PlannedDate string            `json:"plannedDate"`
		Notes       string            `json:"notes"`
	}
	b, ok := decodeWrite[ingredientStockCountInput](w, r)
	if !ok {
		return
	}
	if b.Location.Kind == "outlet" && !locationInScope(r, b.Location.Kind, b.Location.ID) {
		httpx.Err(w, http.StatusForbidden, msgLocationOutOfScope)
		return
	}
	c, _ := h.caller(r)
	in := write.IngredientStockCount{
		Name:        b.Name,
		LocKind:     b.Location.Kind,
		LocID:       b.Location.ID,
		PlannedDate: b.PlannedDate,
		Notes:       b.Notes,
	}
	id, err := h.Write.CreateIngredientStockCount(r.Context(), c.userID, in)
	h.created(w, r, id, err)
}

func (h *Handlers) StartIngredientStockCount(w http.ResponseWriter, r *http.Request) {
	if !h.ingredientCountAllowed(w, r) {
		return
	}
	h.mutated(w, r, h.Write.StartIngredientStockCount(r.Context(), chi.URLParam(r, "id")))
}

// ingredientStockCountSaveBody lists the lines that were counted; each must carry its number.
// A line nobody counted is left out and stays uncounted.
type ingredientStockCountSaveBody struct {
	Items []struct {
		write.IngredientStockCountSaveItem
		Counted *float64 `json:"counted"`
	} `json:"items"`
}

func (h *Handlers) SaveIngredientStockCount(w http.ResponseWriter, r *http.Request) {
	if !h.ingredientCountAllowed(w, r) {
		return
	}
	in, ok := decodeWrite[ingredientStockCountSaveBody](w, r)
	if !ok {
		return
	}
	items := make([]write.IngredientStockCountSaveItem, 0, len(in.Items))
	for _, line := range in.Items {
		if line.Counted == nil {
			httpx.Err(w, http.StatusBadRequest, msgCountedRequired)
			return
		}
		item := line.IngredientStockCountSaveItem
		item.Counted = *line.Counted
		items = append(items, item)
	}
	h.mutated(w, r, h.Write.SaveIngredientStockCount(r.Context(), chi.URLParam(r, "id"), items))
}

func (h *Handlers) CompleteIngredientStockCount(w http.ResponseWriter, r *http.Request) {
	if !h.ingredientCountAllowed(w, r) {
		return
	}
	h.mutated(w, r, h.Write.CompleteIngredientStockCount(r.Context(), chi.URLParam(r, "id")))
}

func (h *Handlers) CancelIngredientStockCount(w http.ResponseWriter, r *http.Request) {
	if !h.ingredientCountAllowed(w, r) {
		return
	}
	h.mutated(w, r, h.Write.CancelIngredientStockCount(r.Context(), chi.URLParam(r, "id")))
}
