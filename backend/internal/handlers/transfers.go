package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/httpx"
	"github.com/mandalika/pos-backend/internal/read"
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

// transferSide is the side of a transfer whose stock an action changes.
type transferSide int

const (
	eitherSide transferSide = iota // seeing, drafting, editing and dropping a draft
	sourceSide                     // send, and taking back what was sent
	destSide                       // receive
)

// holdsSide reports whether the caller may act on the stock of that side. Only between two
// outlets does the side count: with a warehouse on one side, reaching the transfer is enough.
func holdsSide(r *http.Request, srcOutlet, dstOutlet string, side transferSide) bool {
	if srcOutlet == "" || dstOutlet == "" || side == eitherSide || auth.CatalogueWide(r.Context()) {
		return true
	}
	outlet := srcOutlet
	if side == destSide {
		outlet = dstOutlet
	}
	return auth.CoverageFrom(r.Context()).Covers(outlet)
}

// sideAllowed answers 403 itself when the caller does not hold the side.
func sideAllowed(w http.ResponseWriter, r *http.Request, ends read.TransferEnds, side transferSide) bool {
	if holdsSide(r, ends.SourceOutletID, ends.DestOutletID, side) {
		return true
	}
	msg := msgTransferSourceSends
	if side == destSide {
		msg = msgTransferDestReceives
	}
	httpx.Err(w, http.StatusForbidden, msg)
	return false
}

// transferAllowed loads the sides of an existing transfer and answers 404 or 403 itself.
// A transfer made from a request is open for everything but the receive.
func (h *Handlers) transferAllowed(w http.ResponseWriter, r *http.Request, id string, side transferSide) (read.TransferEnds, bool) {
	ends, err := h.Repo.TransferEnds(r.Context(), id)
	if err != nil {
		writeErr(w, r, 0, err)
		return ends, false
	}
	if !transferReachable(r, ends.SourceOutletID, ends.DestOutletID) && (!ends.FromRequest || side == destSide) {
		writeTransferRefused(w, ends.SourceOutletID == "" && ends.DestOutletID == "")
		return ends, false
	}
	return ends, sideAllowed(w, r, ends, side)
}

func (h *Handlers) Transfer(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.transferAllowed(w, r, chi.URLParam(r, "id"), eitherSide); !ok {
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
	var id string
	h.keyedMutated(w, r, keyedWrite{
		OpType: "bo.transfer.create", Payload: body, Status: http.StatusCreated,
		Unkeyed: func() (err error) {
			id, err = h.Write.CreateTransfer(r.Context(), c.userID, body)
			return err
		},
		Effect: func(ctx context.Context, tx pgx.Tx) (err error) {
			id, err = h.Write.CreateTransferTx(ctx, tx, c.userID, body)
			return err
		},
		Outcome: func(context.Context, read.RowQuerier) (json.RawMessage, error) {
			return json.Marshal(map[string]any{"data": map[string]string{"id": id}})
		},
	})
}

func (h *Handlers) UpdateTransfer(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.transferAllowed(w, r, chi.URLParam(r, "id"), eitherSide); !ok {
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
	if _, ok := h.transferAllowed(w, r, id, sourceSide); !ok {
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
// every listed line. The items name every line of the transfer exactly once.
type transferReceiveBody struct {
	Items []struct {
		write.TransferReceiveItem
		ReceivedQty *int `json:"receivedQty"`
	} `json:"items"`
	DiscrepancyReason string `json:"discrepancyReason"`
}

func (h *Handlers) ReceiveTransfer(w http.ResponseWriter, r *http.Request) {
	if _, ok := h.transferAllowed(w, r, chi.URLParam(r, "id"), destSide); !ok {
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
	var waiting bool
	err := h.Write.ReceiveTransfer(r.Context(), chi.URLParam(r, "id"), body, write.ReceiveMeta{
		ReceivedBy: c.userID, ReceivedVia: "backoffice", Waiting: &waiting,
	})
	if errors.Is(err, write.ErrReceiveWaiting) {
		httpx.Err(w, http.StatusConflict, write.MsgReceiveWaiting)
		return
	}
	if err == nil && waiting {
		h.invalidate(r)
		writeJSON(w, http.StatusOK, map[string]bool{"ok": true, "waitingApproval": true})
		return
	}
	h.mutated(w, r, err)
}

func (h *Handlers) CancelTransfer(w http.ResponseWriter, r *http.Request) {
	id := chi.URLParam(r, "id")
	ends, ok := h.transferAllowed(w, r, id, eitherSide)
	if !ok {
		return
	}
	// Whether the transfer was sent is only known under the write's row lock, so a caller who
	// may not take the goods back gets the write that cancels a draft only.
	cancel, cancelTx := h.Write.CancelTransfer, h.Write.CancelTransferTx
	if !holdsSide(r, ends.SourceOutletID, ends.DestOutletID, sourceSide) {
		cancel, cancelTx = h.Write.CancelDraftTransfer, h.Write.CancelDraftTransferTx
	}
	h.keyedMutated(w, r, keyedWrite{
		OpType: "bo.transfer.cancel", Payload: map[string]string{"transferId": id},
		Unkeyed: func() error { return cancel(r.Context(), id) },
		Effect: func(ctx context.Context, tx pgx.Tx) error {
			return cancelTx(ctx, tx, id, callerUserID(r))
		},
		OnErr: cancelRefused,
	})
}

// cancelRefused answers a cancel that only the source may make (403) and one of a transfer
// whose count waits for approval (409).
func cancelRefused(w http.ResponseWriter, err error) bool {
	switch {
	case errors.Is(err, write.ErrCancelSentSourceOnly):
		httpx.Err(w, http.StatusForbidden, write.MsgCancelSentSourceOnly)
	case errors.Is(err, write.ErrCancelWhileWaiting):
		httpx.Err(w, http.StatusConflict, write.MsgCancelWhileWaiting)
	default:
		return false
	}
	return true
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
