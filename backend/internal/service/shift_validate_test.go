package service

import (
	"context"
	"errors"
	"math"
	"testing"
)

// ValidateShiftOutlet refuses (never panics or hits SQL) for an empty/malformed
// outlet or shift id, and accepts an empty shiftId without touching the pool.
func TestValidateShiftOutletLocalChecks(t *testing.T) {
	s := &OrderService{} // nil pool: any query would panic
	const id = "11111111-1111-4111-8111-111111111111"
	for _, c := range []struct{ outlet, shift string }{{"", id}, {"not-a-uuid", id}, {id, "not-a-uuid"},
		{id, "urn:uuid:" + id}, {id, "{" + id + "}"}, {id, "11111111111141118111111111111111"}} {
		if err := s.ValidateShiftOutlet(context.Background(), c.outlet, c.shift); !errors.Is(err, ErrShiftNotInOutlet) {
			t.Fatalf("outlet=%q shift=%q: %v", c.outlet, c.shift, err)
		}
	}
	if err := s.ValidateShiftOutlet(context.Background(), "", ""); err != nil {
		t.Fatalf("empty shiftId must be allowed: %v", err)
	}
}

// checkCashFlow: the amount is at least 0.01 and at most the money limit; the direct route takes
// only in and out, a tablet also the two old types.
func TestCheckCashFlow(t *testing.T) {
	for _, c := range []struct {
		name           string
		kind           string
		amount         float64
		direct, tablet error
	}{
		{"in", "in", 1500, nil, nil},
		{"out", "out", 1500, nil, nil},
		{"smallest", "in", 0.01, nil, nil},
		{"largest", "in", maxSaleMoney, nil, nil},
		{"zero", "in", 0, ErrCashFlowAmount, ErrCashFlowAmount},
		{"negative", "in", -1, ErrCashFlowAmount, ErrCashFlowAmount},
		{"rounds to zero", "in", 0.004, ErrCashFlowAmount, ErrCashFlowAmount},
		{"not a number", "in", math.NaN(), ErrCashFlowAmount, ErrCashFlowAmount},
		{"above the limit", "in", maxSaleMoney + 1, ErrCashFlowAmount, ErrCashFlowAmount},
		{"infinite", "in", math.Inf(1), ErrCashFlowAmount, ErrCashFlowAmount},
		{"no type", "", 1500, ErrCashFlowType, ErrCashFlowType},
		{"unknown type", "cash_in", 1500, ErrCashFlowType, ErrCashFlowType},
		{"expense", "expense", 1500, ErrCashFlowType, nil},
		{"withdrawal", "withdrawal", 1500, ErrCashFlowType, nil},
	} {
		in := CashFlowInput{Type: c.kind, Amount: c.amount}
		if err := checkCashFlow(in); !errors.Is(err, c.direct) || (c.direct == nil && err != nil) {
			t.Errorf("%s, direct: %v, want %v", c.name, err, c.direct)
		}
		in.FromTablet = true
		if err := checkCashFlow(in); !errors.Is(err, c.tablet) || (c.tablet == nil && err != nil) {
			t.Errorf("%s, tablet: %v, want %v", c.name, err, c.tablet)
		}
	}
}
