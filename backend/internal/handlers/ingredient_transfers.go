package handlers

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/httpx"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/write"
)

func (h *Handlers) IngredientTransfers(w http.ResponseWriter, r *http.Request) {
	p, l := pageLimit(r)
	q := r.URL.Query()
	status := q.Get("status")
	from := q.Get("from")
	to := q.Get("to")
	locKind := q.Get("locKind")
	locID := q.Get("locID")
	if locKind != "" && locKind != "outlet" && locKind != "warehouse" {
		httpx.Err(w, http.StatusBadRequest, "locKind harus outlet atau warehouse")
		return
	}
	rows, total, err := h.Repo.IngredientTransfers(r.Context(), outletLimit(r), p, l, status, from, to, locKind, locID)
	if err != nil {
		writeErr(w, r, 500, err)
		return
	}
	writeJSON(w, http.StatusOK, api.IngredientTransferListResponse{Data: rows, Meta: *meta(total, p, l)})
}

// ingredientTransferAllowed is transferAllowed for the ingredient transfers. There is no
// request exception: a Permintaan Barang carries products only.
func (h *Handlers) ingredientTransferAllowed(w http.ResponseWriter, r *http.Request, side transferSide) (read.TransferEnds, bool) {
	ends, err := h.Repo.IngredientTransferEnds(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, r, 0, err)
		return ends, false
	}
	if !transferReachable(r, ends.SourceOutletID, ends.DestOutletID) {
		writeTransferRefused(w, ends.SourceOutletID == "" && ends.DestOutletID == "")
		return ends, false
	}
	return ends, sideAllowed(w, r, ends, side)
}

func (h *Handlers) IngredientTransfer(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.ingredientTransferAllowed(w, r, eitherSide); !ok {
		return
	}
	t, err := h.Repo.IngredientTransfer(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, r, http.StatusBadRequest, err)
		return
	}
	writeJSON(w, http.StatusOK, api.IngredientTransferResponse{Data: t})
}

func (h *Handlers) CreateIngredientTransfer(w http.ResponseWriter, r *http.Request) {
	// Body: {source:{kind,id}, dest:{kind,id}, note, items:[{ingredientId,qty}]}
	// write.IngredientTransferCreate has Source/Dest as TransferLoc{Kind,ID} — matches JSON exactly.
	in, ok := decodeWrite[write.IngredientTransferCreate](w, r)
	if !ok {
		return
	}
	if src, dst := outletOfLoc(in.Source), outletOfLoc(in.Dest); !transferReachable(r, src, dst) {
		writeTransferRefused(w, in.Source.Kind == "warehouse" && in.Dest.Kind == "warehouse")
		return
	}
	c, _ := h.caller(r)
	id, err := h.Write.CreateIngredientTransfer(r.Context(), c.userID, in)
	h.created(w, r, id, err)
}

func (h *Handlers) SendIngredientTransfer(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.ingredientTransferAllowed(w, r, sourceSide); !ok {
		return
	}
	c, _ := h.caller(r)
	h.mutated(w, r, h.Write.SendIngredientTransfer(r.Context(), c.userID, chi.URLParam(r, "id")))
}

// ingredientTransferReceiveBody is write.IngredientTransferReceive with a receivedQty that
// must be present on every listed line.
type ingredientTransferReceiveBody struct {
	Items []struct {
		write.IngredientTransferReceiveItem
		ReceivedQty *float64 `json:"receivedQty"`
	} `json:"items"`
	DiscrepancyReason string `json:"discrepancyReason"`
}

func (h *Handlers) ReceiveIngredientTransfer(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.ingredientTransferAllowed(w, r, destSide); !ok {
		return
	}
	body, ok := decodeWrite[ingredientTransferReceiveBody](w, r)
	if !ok {
		return
	}
	in := write.IngredientTransferReceive{DiscrepancyReason: body.DiscrepancyReason}
	for _, line := range body.Items {
		if line.ReceivedQty == nil {
			httpx.Err(w, http.StatusBadRequest, msgReceivedQtyRequired)
			return
		}
		item := line.IngredientTransferReceiveItem
		item.ReceivedQty = *line.ReceivedQty
		in.Items = append(in.Items, item)
	}
	c, _ := h.caller(r)
	h.mutated(w, r, h.Write.ReceiveIngredientTransfer(r.Context(), c.userID, chi.URLParam(r, "id"), in))
}

type ingredientTransferCancelBody struct {
	Reason string `json:"reason"`
}

func (h *Handlers) CancelIngredientTransfer(w http.ResponseWriter, r *http.Request) {
	ends, ok := h.ingredientTransferAllowed(w, r, eitherSide)
	if !ok {
		return
	}
	in, ok := decodeWrite[ingredientTransferCancelBody](w, r)
	if !ok {
		return
	}
	c, _ := h.caller(r)
	draftOnly := !holdsSide(r, ends.SourceOutletID, ends.DestOutletID, sourceSide)
	err := h.Write.CancelIngredientTransfer(r.Context(), c.userID, chi.URLParam(r, "id"), in.Reason, draftOnly)
	if err != nil && cancelRefused(w, err) {
		return
	}
	h.mutated(w, r, err)
}
