package service

import (
	"context"
	"errors"
	"fmt"
	"math"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/apperr"
)

// PointHoldTTL is how long a hold keeps its points away from other sales. The hold itself does not
// end: it confirms the points of its own sale whenever that sale arrives.
const PointHoldTTL = 30 * time.Minute

// Why a hold was not given.
const (
	PointHoldNotEnough           = "not_enough"
	PointHoldRateChanged         = "rate_changed"
	PointHoldLoyaltyOff          = "loyalty_off"
	PointHoldCustomerUnavailable = "customer_unavailable"
)

// ErrPointHoldSaved refuses a hold for a sale uuid that already used its hold, or belongs to another outlet.
var ErrPointHoldSaved = apperr.New(apperr.Rejected, "Transaksi ini sudah tersimpan.")

type PointHoldInput struct {
	OrderUUID, CustomerID, OutletID, UserID string
	ReleaseOrderUUID                        string  // the uuid the same cart had before, "" = none
	Points                                  int     // 0 releases the hold of OrderUUID
	RedemptionRate                          float64 // the point value the tablet prices with
}

// PointHoldResult: Reason is empty when held or released. Available is set with not_enough only.
type PointHoldResult struct {
	Held      bool
	Reason    string
	Available int
}

// HoldPoints confirms online the points one sale is about to use and reserves them for PointHoldTTL.
// A customer can use the balance minus the points debt and minus what other sales hold.
func (s *OrderService) HoldPoints(ctx context.Context, in PointHoldInput) (PointHoldResult, error) {
	tx, err := s.Pool.Begin(ctx)
	if err != nil {
		return PointHoldResult{}, err
	}
	defer tx.Rollback(ctx)
	res, err := holdPointsTx(ctx, tx, in)
	if err != nil {
		return PointHoldResult{}, err
	}
	if err := tx.Commit(ctx); err != nil {
		return PointHoldResult{}, fmt.Errorf("commit point hold: %w", err)
	}
	return res, nil
}

// holdPointsTx locks the customer before any hold row, as the sale and the merge do.
func holdPointsTx(ctx context.Context, tx pgx.Tx, in PointHoldInput) (PointHoldResult, error) {
	if in.Points == 0 {
		return PointHoldResult{}, releasePointHold(ctx, tx, in.OrderUUID, in.OutletID)
	}
	unavailable := PointHoldResult{Reason: PointHoldCustomerUnavailable}
	customerID, goneReason, err := lockSaleCustomer(ctx, tx, in.CustomerID)
	if err != nil {
		return PointHoldResult{}, err
	}
	if goneReason != "" {
		return unavailable, nil
	}
	var balance, debt int
	err = tx.QueryRow(ctx, `SELECT points, points_debt FROM customers WHERE id=$1 FOR UPDATE`, customerID).Scan(&balance, &debt)
	if errors.Is(err, pgx.ErrNoRows) {
		return unavailable, nil // not synced yet
	}
	if err != nil {
		return PointHoldResult{}, fmt.Errorf("load points for hold: %w", err)
	}
	if in.ReleaseOrderUUID != "" && in.ReleaseOrderUUID != in.OrderUUID {
		if err := releasePointHold(ctx, tx, in.ReleaseOrderUUID, in.OutletID); err != nil {
			return PointHoldResult{}, err
		}
	}
	enabled, _, rate, err := loadLoyalty(ctx, tx)
	if err != nil {
		return PointHoldResult{}, fmt.Errorf("load loyalty settings: %w", err)
	}
	if !enabled || rate <= 0 {
		return PointHoldResult{Reason: PointHoldLoyaltyOff}, nil
	}
	if math.Abs(rate-in.RedemptionRate) > 0.00005 { // the column keeps four decimals
		return PointHoldResult{Reason: PointHoldRateChanged}, nil
	}
	others, err := heldByOtherSales(ctx, tx, customerID, in.OrderUUID)
	if err != nil {
		return PointHoldResult{}, err
	}
	if available := max(balance-debt-others, 0); in.Points > available {
		return PointHoldResult{Reason: PointHoldNotEnough, Available: available},
			releasePointHold(ctx, tx, in.OrderUUID, in.OutletID)
	}
	tag, err := tx.Exec(ctx, `
		INSERT INTO loyalty_point_holds AS h
		  (order_uuid, customer_id, outlet_id, points, redemption_rate, created_by, expires_at)
		VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(secs => $7))
		ON CONFLICT (order_uuid) DO UPDATE SET customer_id=EXCLUDED.customer_id, points=EXCLUDED.points,
		  redemption_rate=EXCLUDED.redemption_rate, created_by=EXCLUDED.created_by, expires_at=EXCLUDED.expires_at
		  WHERE h.outlet_id=EXCLUDED.outlet_id AND h.used_at IS NULL`,
		in.OrderUUID, customerID, in.OutletID, in.Points, rate, nullUUID(in.UserID), PointHoldTTL.Seconds())
	if err != nil {
		return PointHoldResult{}, fmt.Errorf("store point hold: %w", err)
	}
	if tag.RowsAffected() == 0 {
		return PointHoldResult{}, ErrPointHoldSaved
	}
	return PointHoldResult{Held: true}, nil
}

// heldByOtherSales is the points of a customer that sales other than this one hold now. The caller
// holds the customer lock.
func heldByOtherSales(ctx context.Context, tx pgx.Tx, customerID, orderUUID string) (int, error) {
	var points int
	if err := tx.QueryRow(ctx, `SELECT COALESCE(sum(points),0)::int FROM loyalty_point_holds
		WHERE customer_id=$1 AND order_uuid IS DISTINCT FROM $2 AND used_at IS NULL AND expires_at>now()`,
		customerID, nullUUID(orderUUID)).Scan(&points); err != nil {
		return 0, fmt.Errorf("load held points: %w", err)
	}
	return points, nil
}

// releasePointHold frees a hold's points for other sales. The row stays, for its own sale.
func releasePointHold(ctx context.Context, tx pgx.Tx, orderUUID, outletID string) error {
	if _, err := tx.Exec(ctx, `UPDATE loyalty_point_holds SET expires_at=now()
		WHERE order_uuid=$1 AND outlet_id=$2 AND used_at IS NULL AND expires_at>now()`, orderUUID, outletID); err != nil {
		return fmt.Errorf("release point hold: %w", err)
	}
	return nil
}

// takePointHold marks the hold of a sale as used and gives what it confirmed. An expired or released
// hold still counts.
func takePointHold(ctx context.Context, tx pgx.Tx, orderUUID, customerID, outletID string) (points int, rate float64, found bool, err error) {
	err = tx.QueryRow(ctx, `UPDATE loyalty_point_holds SET used_at=now()
		WHERE order_uuid=$1 AND customer_id=$2 AND outlet_id=$3 RETURNING points, redemption_rate::float8`,
		orderUUID, customerID, outletID).Scan(&points, &rate)
	if errors.Is(err, pgx.ErrNoRows) {
		return 0, 0, false, nil
	}
	if err != nil {
		return 0, 0, false, fmt.Errorf("take point hold: %w", err)
	}
	return points, rate, true, nil
}
