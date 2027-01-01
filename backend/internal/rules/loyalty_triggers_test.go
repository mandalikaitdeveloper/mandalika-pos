package rules

import (
	"testing"
	"time"
)

// Every trigger in LoyaltyTriggers can fire, and nothing else does: the list a rule is checked
// against when it is saved and the switch that evaluates it must not drift apart.
func TestEveryLoyaltyTriggerCanFire(t *testing.T) {
	saleDay := day(2026, time.August, 8) // day = month, and some weekday
	spend := 100.0
	ctx := EvalContext{
		SaleDate: saleDay, Total: spend, ProductIDs: map[string]bool{"p1": true},
		Customer: EvalCustomer{Birthday: &saleDay, Anniversary: &saleDay},
	}
	rule := func(trigger string) LoyaltyCondition {
		return LoyaltyCondition{Name: "x", Type: "always_on", IsActive: true, Trigger: trigger,
			ActiveDays: []int{int(saleDay.Weekday())}, ApplicableProductIDs: []string{"p1"}, MinimumSpend: &spend}
	}
	for _, trigger := range LoyaltyTriggers {
		if !rule(trigger).matches(ctx) {
			t.Errorf("%s never fires", trigger)
		}
	}
	for _, trigger := range []string{"", "full_moon"} {
		if rule(trigger).matches(ctx) {
			t.Errorf("%q fires although it is not in the list", trigger)
		}
	}
	for _, trigger := range YearlyGiftTriggers {
		if !rule(trigger).matches(ctx) {
			t.Errorf("yearly trigger %s never fires", trigger)
		}
	}
}
