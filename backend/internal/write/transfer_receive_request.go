package write

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/apperr"
)

// A transfer counted with a difference while stock approval is on waits for a second person:
// the count is kept here, the transfer stays in_transit and no stock moves until an approver who
// took no part in it approves. Lock order everywhere: transfer row, then request row.

var (
	// ErrReceiveWaiting refuses another receipt while one waits. Its code is the competing
	// receipt's, so a tablet keeps its count for review.
	ErrReceiveWaiting = apperr.New(apperr.CompetingReceipt, MsgReceiveWaiting)
	// ErrCancelWhileWaiting refuses a cancel while a count waits.
	ErrCancelWhileWaiting = apperr.New(apperr.Conflict, MsgCancelWhileWaiting)
)

// heldLine is one product and size of a waiting count, as stored in items.
type heldLine struct {
	ProductID   string `json:"productId"`
	VariantSize string `json:"variantSize"`
	SentQty     int    `json:"sentQty"`
	ReceivedQty int    `json:"receivedQty"`
}

// receiveRequests reports what the transfer's requests say about a receipt: mine, this key
// already handed in a count (whatever was decided since); mineWaiting, that count still waits;
// waiting, some count waits.
func receiveRequests(ctx context.Context, tx pgx.Tx, transferID, key string) (mine, mineWaiting, waiting bool, err error) {
	err = tx.QueryRow(ctx,
		`SELECT COALESCE(bool_or(idempotency_key = NULLIF($2,'')), false),
		        COALESCE(bool_or(idempotency_key = NULLIF($2,'') AND status='pending_approval'), false),
		        COALESCE(bool_or(status='pending_approval'), false)
		   FROM transfer_receive_requests WHERE transfer_id=$1`, transferID, key).Scan(&mine, &mineWaiting, &waiting)
	return mine, mineWaiting, waiting, err
}

// holdReceive keeps a count for approval. Lines of one product and size are summed. The key is
// stored on the transfer as a completed receive stores it, so a resend is recognised. Nothing
// about stock changes; the destination's tablets pull again, which drops their provisional stock.
func holdReceive(ctx context.Context, tx pgx.Tx, id string, t transferRow, lines []transferLine, received []int, reason string, meta ReceiveMeta) error {
	requester, pinApprover := meta.ReceivedBy, ""
	if meta.Approval != nil {
		requester, pinApprover = meta.Approval.RequesterID, meta.ReceivedBy
	}
	if !isUUID(requester) {
		return apperr.New(apperr.Forbidden, "tidak berwenang")
	}
	var items []heldLine
	for i, l := range lines { // lines are sorted by product and size
		if n := len(items); n > 0 && items[n-1].ProductID == l.pid && items[n-1].VariantSize == l.size {
			items[n-1].SentQty += l.sent
			items[n-1].ReceivedQty += received[i]
			continue
		}
		items = append(items, heldLine{ProductID: l.pid, VariantSize: l.size, SentQty: l.sent, ReceivedQty: received[i]})
	}
	raw, err := json.Marshal(items)
	if err != nil {
		return err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO transfer_receive_requests
		   (transfer_id, items, discrepancy_reason, received_via, idempotency_key, requested_by, received_by)
		 VALUES ($1,$2,$3,$4,$5,$6,$7)`,
		id, raw, reason, meta.ReceivedVia, nullStr(meta.IdempotencyKey), requester, nullUUID(pinApprover)); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE transfers SET received_idempotency_key=$2 WHERE id=$1`,
		id, nullStr(meta.IdempotencyKey)); err != nil {
		return err
	}
	return bumpDestination(ctx, tx, t)
}

// bumpDestination makes the destination outlet's tablets pull their transfers again.
func bumpDestination(ctx context.Context, tx pgx.Tx, t transferRow) error {
	if t.dstOutlet == nil {
		return nil
	}
	return bumpVersionOutlets(ctx, tx, "products", []string{*t.dstOutlet})
}

type receiveRequest struct {
	status, reason, via, key, requestedBy, receivedBy string
	items                                             []heldLine
}

// lockReceiveRequest locks the transfer, then one of its requests, and checks that the user may
// decide at the destination (the source for a warehouse destination).
func lockReceiveRequest(ctx context.Context, tx pgx.Tx, transferID, requestID, userID string) (transferRow, receiveRequest, error) {
	var q receiveRequest
	if !isUUID(transferID) || !isUUID(requestID) {
		return transferRow{}, q, ErrNotFound
	}
	t, err := loadTransfer(ctx, tx, transferID)
	if err != nil {
		return t, q, err
	}
	var raw []byte
	err = tx.QueryRow(ctx,
		`SELECT status, discrepancy_reason, received_via, COALESCE(idempotency_key,''), requested_by::text,
		        COALESCE(received_by::text,''), items
		   FROM transfer_receive_requests WHERE id=$1 AND transfer_id=$2 FOR UPDATE`, requestID, transferID).
		Scan(&q.status, &q.reason, &q.via, &q.key, &q.requestedBy, &q.receivedBy, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return t, q, ErrNotFound
	}
	if err != nil {
		return t, q, err
	}
	if err := json.Unmarshal(raw, &q.items); err != nil {
		return t, q, err
	}
	outlet := ""
	if t.dstOutlet != nil {
		outlet = *t.dstOutlet
	} else if t.srcOutlet != nil {
		outlet = *t.srcOutlet
	}
	// Eligibility first, so a user who may not decide cannot probe the request's state.
	return t, q, requireApprover(ctx, tx, userID, outlet)
}

// transferParticipant reports whether the user created or sent the transfer.
func transferParticipant(ctx context.Context, tx pgx.Tx, transferID, userID string) (bool, error) {
	var took bool
	err := tx.QueryRow(ctx, `
		SELECT EXISTS(SELECT 1 FROM transfers WHERE id=$1 AND created_by::text=$2)
		    OR EXISTS(SELECT 1 FROM stock_movements WHERE ref_type='transfer' AND ref_id=$1
		               AND kind='transfer_out' AND actor=$2)`, transferID, userID).Scan(&took)
	return took, err
}

func decideReceiveRequest(ctx context.Context, tx pgx.Tx, requestID, status, userID, note string) error {
	_, err := tx.Exec(ctx,
		`UPDATE transfer_receive_requests SET status=$2, decided_by=$3, decided_at=now(), decision_note=$4 WHERE id=$1`,
		requestID, status, userID, nullStr(strings.TrimSpace(note)))
	return err
}

// tookPartInReceipt reports whether the user handed in the count or typed the PIN for it on the
// tablet.
func (q receiveRequest) tookPartInReceipt(userID string) bool {
	return strings.EqualFold(q.requestedBy, userID) || strings.EqualFold(q.receivedBy, userID)
}

// ApproveTransferReceiveTx books a waiting count inside the caller's transaction. The approver is
// never the counter, the PIN approver, the creator or the sender of the transfer.
func (r *Repo) ApproveTransferReceiveTx(ctx context.Context, tx pgx.Tx, transferID, requestID, approverID, note string) error {
	t, q, err := lockReceiveRequest(ctx, tx, transferID, requestID, approverID)
	if err != nil {
		return err
	}
	if q.status != "pending_approval" || t.status != "in_transit" {
		return ErrApprovalNotPending
	}
	took, err := transferParticipant(ctx, tx, transferID, approverID)
	if err != nil {
		return err
	}
	if took || q.tookPartInReceipt(approverID) {
		return ErrApprovalSelf
	}
	if err := decideReceiveRequest(ctx, tx, requestID, "approved", approverID, note); err != nil {
		return err
	}
	receivedBy := q.receivedBy
	if receivedBy == "" {
		receivedBy = q.requestedBy
	}
	items := make([]TransferReceiveItem, len(q.items))
	for i, l := range q.items {
		items[i] = TransferReceiveItem{ProductID: l.ProductID, VariantSize: l.VariantSize, ReceivedQty: l.ReceivedQty}
	}
	// Last: it ends with the destination's stock counter.
	return receiveTransferTx(ctx, tx, transferID, TransferReceive{Items: items, DiscrepancyReason: q.reason},
		ReceiveMeta{ReceivedBy: receivedBy, ReceivedVia: q.via, IdempotencyKey: q.key, approved: true})
}

// RejectTransferReceiveTx declines a waiting count: no stock moves and the transfer can be
// received again. The decider is an approver other than the counter; the PIN approver, the
// creator and the sender may reject, though none of them may approve.
func (r *Repo) RejectTransferReceiveTx(ctx context.Context, tx pgx.Tx, transferID, requestID, userID, note string) error {
	t, q, err := lockReceiveRequest(ctx, tx, transferID, requestID, userID)
	if err != nil {
		return err
	}
	if q.status != "pending_approval" {
		return ErrApprovalNotPending
	}
	if strings.EqualFold(q.requestedBy, userID) {
		return ErrApprovalSelf
	}
	if err := decideReceiveRequest(ctx, tx, requestID, "rejected", userID, note); err != nil {
		return err
	}
	return bumpDestination(ctx, tx, t)
}
