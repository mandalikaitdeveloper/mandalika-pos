package handlers

import (
	"context"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/httpx"
	"github.com/mandalika/pos-backend/internal/write"
)

func (h *Handlers) Transfers(w http.ResponseWriter, r *http.Request) {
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
	rows, total, err := h.Repo.Transfers(r.Context(), outletLimit(r), status, from, to, locKind, locID, p, l)
	if err != nil {
		writeErr(w, r, 500, err)
		return
	}
	writeJSON(w, http.StatusOK, api.TransferListResponse{Data: rows, Meta: *meta(total, p, l)})
}

// transferReachable: an admin and a "Semua Outlet" manager reach every transfer; anyone
// else needs to cover the outlet of one side ("" is a warehouse side, so warehouse to
// warehouse is out of their reach).
func transferReachable(r *http.Request, srcOutlet, dstOutlet string) bool {
	cov := auth.CoverageFrom(r.Context())
	return auth.CatalogueWide(r.Context()) || cov.Covers(srcOutlet) || cov.Covers(dstOutlet)
}

// outletOfLoc is the outlet id of one side of a new transfer, "" for any other kind.
func outletOfLoc(l write.TransferLoc) string {
	if l.Kind == "outlet" {
		return l.ID
	}
	return ""
}

func writeTransferRefused(w http.ResponseWriter, warehousesOnly bool) {
	if warehousesOnly {
		httpx.Err(w, http.StatusForbidden, msgWarehouseTransferWide)
		return
	}
	httpx.Err(w, http.StatusForbidden, msgTransferOutOfScope)
}

// transferAllowed loads the sides of an existing transfer and answers 404 or 403 itself.
// A transfer made from a request is open for everything but the receive.
func (h *Handlers) transferAllowed(w http.ResponseWriter, r *http.Request, id string, receive bool) bool {
	ends, err := h.Repo.TransferEnds(r.Context(), id)
	if err != nil {
		writeErr(w, r, 0, err)
		return false
	}
	if transferReachable(r, ends.SourceOutletID, ends.DestOutletID) || (ends.FromRequest && !receive) {
		return true
	}
	writeTransferRefused(w, ends.SourceOutletID == "" && ends.DestOutletID == "")
	return false
}

func (h *Handlers) Transfer(w http.ResponseWriter, r *http.Request) {
	if !h.transferAllowed(w, r, chi.URLParam(r, "id"), false) {
		return
	}
	v, err := h.Repo.Transfer(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		writeErr(w, r, 0, err) // writeErr maps read.ErrNotFound → 404
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": v})
}

func (h *Handlers) TransferLocationStock(w http.ResponseWriter, r *http.Request) {
	kind := r.URL.Query().Get("kind")
	id := r.URL.Query().Get("id")
	if kind != "warehouse" && kind != "outlet" {
		httpx.Err(w, http.StatusBadRequest, "kind harus 'warehouse' atau 'outlet'")
		return
	}
	if id == "" {
		httpx.Err(w, http.StatusBadRequest, "id wajib")
		return
	}
	if !locationInScope(r, kind, id) {
		httpx.Err(w, http.StatusForbidden, msgLocationOutOfScope)
		return
	}
	rows, err := h.Repo.LocationStock(r.Context(), kind, id)
	if err != nil {
		writeErr(w, r, 500, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": rows})
}

func (h *Handlers) CreateTransfer(w http.ResponseWriter, r *http.Request) {
	body, ok := decodeWrite[write.TransferCreate](w, r)
	if !ok {
		return
	}
	if !transferReachable(r, outletOfLoc(body.Source), outletOfLoc(body.Dest)) {
		writeTransferRefused(w, body.Source.Kind == "warehouse" && body.Dest.Kind == "warehouse")
		return
	}
	c, _ := h.caller(r)
	id, err := h.Write.CreateTransfer(r.Context(), c.userID, body)
	h.created(w, r, id, err)
}

func (h *Handlers) UpdateTransfer(w http.ResponseWriter, r *http.Request) {
	if !h.transferAllowed(w, r, chi.URLParam(r, "id"), false) {
		return
	}
	body, ok := decodeWrite[write.TransferCreate](w, r)
	if !ok {
		return
	}
	h.mutated(w, r, h.Write.UpdateTransferDraft(r.Context(), chi.URLParam(r, "id"), body))
}

func (h *Handlers) SendTransfer(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !h.transferAllowed(w, r, id, false) {
		return
	}
	h.keyedMutated(w, r, keyedWrite{
		OpType: "bo.transfer.send", Payload: map[string]string{"transferId": id},
		Unkeyed: func() error { return h.Write.SendTransferBy(r.Context(), id, callerUserID(r)) },
		Effect: func(ctx context.Context, tx pgx.Tx) error {
			return h.Write.SendTransferTx(ctx, tx, id, callerUserID(r))
		},
	})
}

// transferReceiveBody is write.TransferReceive with a receivedQty that must be present on
// every listed line. An absent items list still means "received in full".
type transferReceiveBody struct {
	Items []struct {
		write.TransferReceiveItem
		ReceivedQty *int `json:"receivedQty"`
	} `json:"items"`
	DiscrepancyReason string `json:"discrepancyReason"`
}

func (h *Handlers) ReceiveTransfer(w http.ResponseWriter, r *http.Request) {
	if !h.transferAllowed(w, r, chi.URLParam(r, "id"), true) {
		return
	}
	in, ok := decodeWrite[transferReceiveBody](w, r)
	if !ok {
		return
	}
	body := write.TransferReceive{DiscrepancyReason: in.DiscrepancyReason}
	for _, line := range in.Items {
		if line.ReceivedQty == nil {
			httpx.Err(w, http.StatusBadRequest, msgReceivedQtyRequired)
			return
		}
		item := line.TransferReceiveItem
		item.ReceivedQty = *line.ReceivedQty
		body.Items = append(body.Items, item)
	}
	c, _ := h.caller(r)
	h.mutated(w, r, h.Write.ReceiveTransfer(r.Context(), chi.URLParam(r, "id"), body, write.ReceiveMeta{
		ReceivedBy: c.userID, ReceivedVia: "backoffice",
	}))
}

func (h *Handlers) CancelTransfer(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	if !h.transferAllowed(w, r, id, false) {
		return
	}
	h.keyedMutated(w, r, keyedWrite{
		OpType: "bo.transfer.cancel", Payload: map[string]string{"transferId": id},
		Unkeyed: func() error { return h.Write.CancelTransfer(r.Context(), id) },
		Effect: func(ctx context.Context, tx pgx.Tx) error {
			return h.Write.CancelTransferTx(ctx, tx, id, callerUserID(r))
		},
	})
}

func (h *Handlers) GetInboundTransfers(w http.ResponseWriter, r *http.Request) {
	c, _ := h.caller(r)
	if c.outletID == "" {
		writeJSON(w, http.StatusOK, map[string]any{"data": []any{}})
		return
	}
	rows, err := h.Repo.TransfersForOutlet(r.Context(), c.outletID, "in_transit")
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": rows})
}

func (h *Handlers) GetOutletTransfers(w http.ResponseWriter, r *http.Request) {
	c, _ := h.caller(r)
	status := r.URL.Query().Get("status")
	if status != "completed" && status != "cancelled" {
		httpx.Err(w, http.StatusBadRequest, "status harus completed atau cancelled")
		return
	}
	if c.outletID == "" {
		writeJSON(w, http.StatusOK, map[string]any{"data": []any{}})
		return
	}
	rows, err := h.Repo.OutletTransferHistory(r.Context(), c.outletID, status)
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"data": rows})
}
