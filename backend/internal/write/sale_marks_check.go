package write

import (
	"context"
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/apperr"
)

const saleMarksNoteMax = 500

var (
	errMarksNoteMissing = apperr.New(apperr.Rejected, "Alasan wajib diisi.")
	errMarksNoteLong    = apperr.New(apperr.Rejected, "Alasan maksimal 500 karakter.")
	errMarksCancelled   = apperr.New(apperr.Conflict, "Transaksi ini sudah dibatalkan, jadi tandanya tidak perlu dicek.")
	errMarksNone        = apperr.New(apperr.Conflict, "Transaksi ini tidak punya tanda harga atau hadiah.")
	errMarksInvolved    = apperr.New(apperr.Forbidden,
		"Tanda ini harus dicek orang lain, bukan kasir transaksi ini atau orang yang memperbaikinya.")
)

// CheckSaleMarks closes the price and gift marks of one sale with the reason of userID, who must not be one of the
// people of the sale: a cashier of it or of a sale it replaced, or whoever voided or replaced one of those.
// outletID "" means any outlet. The check cannot be changed afterwards (migration 0137); the same person sending
// the same reason again succeeds, so a lost answer is safe to repeat.
func (r *Repo) CheckSaleMarks(ctx context.Context, orderID, outletID, userID, note string) error {
	if _, err := uuid.Parse(orderID); err != nil {
		return ErrNotFound
	}
	note = strings.TrimSpace(note)
	if note == "" {
		return errMarksNoteMissing
	}
	if utf8.RuneCountInString(note) > saleMarksNoteMax {
		return errMarksNoteLong
	}
	return retryBusy(ctx, func() error {
		return r.inTx(ctx, func(tx pgx.Tx) error { return checkSaleMarks(ctx, tx, orderID, outletID, userID, note) })
	})
}

func checkSaleMarks(ctx context.Context, tx pgx.Tx, orderID, outletID, userID, note string) error {
	var status string
	var marked, checked bool
	var by, byName, storedNote string
	// The row lock makes a second check, or a void of this sale, wait for this one, and the other way round.
	err := tx.QueryRow(ctx, `
		SELECT status, price_warning_reason IS NOT NULL OR gift_warning_reason IS NOT NULL, marks_checked_at IS NOT NULL,
		       COALESCE(marks_checked_by::text,''), COALESCE(marks_checked_by_name,''), COALESCE(marks_check_note,'')
		  FROM orders WHERE id=$1 AND ($2='' OR outlet_id::text=$2) FOR NO KEY UPDATE`, orderID, outletID).
		Scan(&status, &marked, &checked, &by, &byName, &storedNote)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	if err != nil {
		return err
	}
	switch {
	case checked && strings.EqualFold(by, userID) && storedNote == note:
		return nil
	case checked:
		return apperr.New(apperr.Conflict, "Tanda ini sudah dicek oleh "+byName+". Muat ulang transaksi untuk melihat alasannya.")
	case status == "cancelled":
		return errMarksCancelled
	case !marked:
		return errMarksNone
	}
	// A statement of its own, so that it sees a void that committed while the lock was awaited.
	var involved bool
	if err := tx.QueryRow(ctx, `
		WITH RECURSIVE chain AS (
		  SELECT id, replaces_order_id, cashier_id FROM orders WHERE id = $1
		  UNION ALL
		  SELECT o.id, o.replaces_order_id, o.cashier_id FROM orders o JOIN chain c ON o.id = c.replaces_order_id)
		SELECT EXISTS (SELECT 1 FROM chain WHERE cashier_id = $2)
		    OR EXISTS (SELECT 1 FROM chain c JOIN order_voids v ON v.order_id = c.id
		                 LEFT JOIN order_void_followups f ON f.void_id = v.id
		                WHERE v.voided_by = $2 OR f.actor = $2)`, orderID, userID).Scan(&involved); err != nil {
		return err
	}
	if involved {
		return errMarksInvolved
	}
	_, err = tx.Exec(ctx, `
		UPDATE orders SET marks_checked_at = now(), marks_checked_by = $2,
		       marks_checked_by_name = (SELECT display_name FROM users WHERE id = $2), marks_check_note = $3
		 WHERE id = $1 AND marks_checked_at IS NULL`, orderID, userID, note)
	return err
}
