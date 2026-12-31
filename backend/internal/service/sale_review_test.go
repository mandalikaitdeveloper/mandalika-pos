package service

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
)

type scanRow func(dest ...any) error

func (r scanRow) Scan(dest ...any) error { return r(dest...) }

// storedSaleReads answers the two reads of DifferentSaleReason: the sale, then its outlet's time zone.
type storedSaleReads struct{ at time.Time }

func (q storedSaleReads) QueryRow(_ context.Context, sql string, _ ...any) pgx.Row {
	if strings.Contains(sql, "FROM outlets") {
		return scanRow(func(dest ...any) error {
			zone := "Asia/Jayapura"
			*dest[0].(**string) = &zone
			return nil
		})
	}
	return scanRow(func(dest ...any) error {
		*dest[0].(*string), *dest[1].(*float64), *dest[2].(*time.Time), *dest[3].(*string) = "JPR-7", 200000, q.at, "outlet"
		return nil
	})
}

// Head office reads the time of the stored sale as the outlet's clock showed it.
func TestDifferentSaleReasonUsesTheOutletsTime(t *testing.T) {
	got, err := DifferentSaleReason(context.Background(), storedSaleReads{time.Date(2026, 12, 31, 20, 30, 0, 0, time.UTC)}, "id")
	if err != nil {
		t.Fatal(err)
	}
	if want := "struk JPR-7 (total Rp200.000, 01/01/2027 05.30)"; !strings.Contains(got, want) {
		t.Errorf("%q does not say %q", got, want)
	}
}
