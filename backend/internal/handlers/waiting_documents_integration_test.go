package handlers

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
)

// What head office sees as waiting (opt-in fresh synthetic cluster, port 26513, prefix WD):
// transfer numbers, the ERP outbox state and what a tablet says about data it has not sent.
const (
	wdOutlet = "00000000-0000-4000-8a3d-00000000000a"
	wdOther  = "00000000-0000-4000-8a3d-00000000000b"
)

func TestWaitingDocumentsPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "WD", 26513)
	wdExec(t, ctx, pool, `INSERT INTO outlets (id, name, code) VALUES ($1,'WD Satu','WD-1'), ($2,'WD Dua','WD-2')`, wdOutlet, wdOther)

	wdTransferNumbers(t, ctx, pool)
}

func wdExec(t *testing.T, ctx context.Context, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(ctx, sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func wdTransferNumbers(t *testing.T, ctx context.Context, pool *pgxpool.Pool) {
	kinds := []struct{ table, sequence, prefix string }{
		{"transfers", "transfer_no_seq", "TRF-"},
		{"ingredient_transfers", "ingredient_transfer_no_seq", "ITRF-"},
	}
	next := func(t *testing.T, table string) (no string) {
		t.Helper()
		if err := pool.QueryRow(ctx, `INSERT INTO `+table+` (source_outlet_id, dest_outlet_id)
			VALUES ($1,$2) RETURNING transfer_no`, wdOutlet, wdOther).Scan(&no); err != nil {
			t.Fatal(err)
		}
		return no
	}
	t.Run("transfer_numbers_grow", func(t *testing.T) {
		for _, k := range kinds {
			wdExec(t, ctx, pool, `SELECT setval($1::regclass, 99998)`, k.sequence)
			for _, want := range []string{"99999", "100000", "100001"} {
				if got := next(t, k.table); got != k.prefix+want {
					t.Errorf("%s: number = %q, want %q", k.table, got, k.prefix+want)
				}
			}
		}
	})
	t.Run("transfer_numbers_short", func(t *testing.T) {
		for _, k := range kinds {
			wdExec(t, ctx, pool, `SELECT setval($1::regclass, 6)`, k.sequence)
			if got := next(t, k.table); got != k.prefix+"00007" {
				t.Errorf("%s: number = %q, want %q", k.table, got, k.prefix+"00007")
			}
		}
	})
	t.Run("transfer_numbers_one_step", func(t *testing.T) {
		for _, k := range kinds {
			wdExec(t, ctx, pool, `SELECT setval($1::regclass, 200)`, k.sequence)
			next(t, k.table)
			var last int
			if err := pool.QueryRow(ctx, `SELECT last_value FROM `+k.sequence).Scan(&last); err != nil {
				t.Fatal(err)
			}
			if last != 201 {
				t.Errorf("%s: counter = %d after one insert, want 201", k.table, last)
			}
		}
	})
}
