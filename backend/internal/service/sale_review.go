package service

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5"
)

// DifferentSaleReason is what head office reads on the entry of a sale that was sent under the key of
// another stored sale: that sale's receipt number, total and time of sale at its outlet.
func DifferentSaleReason(ctx context.Context, q rowQueryRower, orderID string) (string, error) {
	var number, outletID string
	var total float64
	var at time.Time
	stored := "lain"
	err := q.QueryRow(ctx, `SELECT order_number, total::float8, COALESCE(client_created_at, created_at), COALESCE(outlet_id::text,'')
		FROM orders WHERE id=$1`, orderID).Scan(&number, &total, &at, &outletID)
	switch {
	case err == nil:
		zone, err := outletZone(ctx, q, outletID)
		if err != nil {
			return "", err
		}
		stored = fmt.Sprintf("%s (total Rp%s, %s)", number, formatRupiahID(roundRupiah(total)), at.In(zone).Format("02/01/2006 15.04"))
	case !errors.Is(err, pgx.ErrNoRows):
		return "", fmt.Errorf("stored sale: %w", err)
	}
	return "Nomor unik penjualan ini sudah dipakai struk " + stored +
		", yang tersimpan dengan isi berbeda. Penjualan ini belum dicatat. Bandingkan keduanya; catat ulang hanya bila memang penjualan lain.", nil
}
