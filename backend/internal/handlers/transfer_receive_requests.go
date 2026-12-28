package handlers

import (
	"context"
	"net/http"
	"strings"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/httpx"
)

// The decisions on a transfer count that waits for a second person (write/transfer_receive_request.go).

type transferReceiveDecision struct {
	RequestID string `json:"requestId"`
	Note      string `json:"note"`
}

func (h *Handlers) ApproveTransferReceive(w http.ResponseWriter, r *http.Request) {
	h.decideTransferReceive(w, r, "bo.transfer.receive.approve", false, h.Write.ApproveTransferReceiveTx)
}

func (h *Handlers) RejectTransferReceive(w http.ResponseWriter, r *http.Request) {
	h.decideTransferReceive(w, r, "bo.transfer.receive.reject", true, h.Write.RejectTransferReceiveTx)
}

func (h *Handlers) decideTransferReceive(w http.ResponseWriter, r *http.Request, opType string, noteRequired bool,
	decide func(ctx context.Context, tx pgx.Tx, transferID, requestID, userID, note string) error) {
	if !requireIdempotencyKey(w, r) {
		return
	}
	body, ok := decodeWrite[transferReceiveDecision](w, r)
	if !ok {
		return
	}
	if _, ok := parseUUID(body.RequestID); !ok || noteTooLong(body.Note) {
		httpx.Err(w, http.StatusBadRequest, "invalid body")
		return
	}
	note := strings.TrimSpace(body.Note)
	if noteRequired && note == "" {
		httpx.Err(w, http.StatusBadRequest, "catatan penolakan wajib diisi")
		return
	}
	id, uid := chi.URLParam(r, "id"), callerUserID(r)
	if _, ok := h.transferAllowed(w, r, id, destSide); !ok {
		return
	}
	h.keyedMutated(w, r, keyedWrite{
		OpType: opType, Payload: map[string]any{"id": id, "requestId": body.RequestID, "note": note},
		Unkeyed: func() error { return errKeyRequired },
		Effect: func(ctx context.Context, tx pgx.Tx) error {
			return decide(ctx, tx, id, body.RequestID, uid, note)
		},
		OnErr: inventoryErr(r),
	})
}
