package write

import (
	"context"
	"errors"
	"testing"

	"github.com/mandalika/pos-backend/internal/apperr"
	"github.com/mandalika/pos-backend/internal/rules"
)

func TestLoyaltyRuleNeedsANameAndAKnownTrigger(t *testing.T) {
	for name, tc := range map[string]struct {
		in   LoyaltyCondition
		want string // "" = accepted
	}{
		"complete":        {LoyaltyCondition{Name: "Poin ganda", Trigger: "double_date"}, ""},
		"no name":         {LoyaltyCondition{Trigger: "double_date"}, "Nama aturan wajib diisi."},
		"only blanks":     {LoyaltyCondition{Name: " \t", Trigger: "double_date"}, "Nama aturan wajib diisi."},
		"no trigger":      {LoyaltyCondition{Name: "Poin ganda"}, "Pemicu aturan tidak dikenal."},
		"unknown trigger": {LoyaltyCondition{Name: "Poin ganda", Trigger: "full_moon"}, "Pemicu aturan tidak dikenal."},
	} {
		t.Run(name, func(t *testing.T) {
			err := tc.in.valid()
			if tc.want == "" {
				if err != nil {
					t.Fatalf("refused: %v", err)
				}
				return
			}
			var coded apperr.Coded
			if err == nil || err.Error() != tc.want || !errors.As(err, &coded) || coded.ErrorCode() != apperr.Rejected {
				t.Fatalf("err = %v, want %q as a refusal", err, tc.want)
			}
			// A Repo without a database: both writes must refuse before they need one.
			if _, got := (&Repo{}).CreateLoyaltyCondition(context.Background(), tc.in); got == nil || got.Error() != tc.want {
				t.Errorf("create: %v, want %q", got, tc.want)
			}
			if got := (&Repo{}).UpdateLoyaltyCondition(context.Background(), "id", tc.in); got == nil || got.Error() != tc.want {
				t.Errorf("update: %v, want %q", got, tc.want)
			}
		})
	}
	for _, trigger := range rules.LoyaltyTriggers {
		if err := (LoyaltyCondition{Name: "x", Trigger: trigger}).valid(); err != nil {
			t.Errorf("%s: %v", trigger, err)
		}
	}
}
