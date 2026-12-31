package rules

import (
	"testing"
	"time"
)

func day(y int, m time.Month, d int) time.Time { return time.Date(y, m, d, 0, 0, 0, 0, time.UTC) }

func TestSameYearlyDay(t *testing.T) {
	leap := day(1996, time.February, 29)
	for _, c := range []struct {
		date, on time.Time
		want     bool
	}{
		{leap, day(2027, time.February, 28), false},
		{leap, day(2027, time.March, 1), true},
		{leap, day(2028, time.February, 28), false},
		{leap, day(2028, time.February, 29), true},
		{leap, day(2028, time.March, 1), false},
		{leap, day(2100, time.March, 1), true}, // 2100 is no leap year
		{day(1990, time.March, 1), day(2027, time.March, 1), true},
		{day(1990, time.March, 1), day(2028, time.February, 29), false},
		{day(1990, time.February, 28), day(2027, time.February, 28), true},
		{day(1990, time.February, 28), day(2027, time.March, 1), false},
		{day(1990, time.February, 28), day(2028, time.February, 29), false},
	} {
		if got := SameYearlyDay(c.date, c.on); got != c.want {
			t.Errorf("SameYearlyDay(%s, %s) = %v, want %v", c.date.Format(time.DateOnly), c.on.Format(time.DateOnly), got, c.want)
		}
	}
}

// A yearly gift that was already taken is not given again. Bonus points and multipliers of the
// same trigger still apply.
func TestEvaluateLoyaltyYearlyGiftTaken(t *testing.T) {
	born := day(1996, time.February, 29)
	cond := func(id, trigger, reward string, value float64) LoyaltyCondition {
		return LoyaltyCondition{ID: id, Type: "always_on", Trigger: trigger, RewardType: reward,
			RewardValue: value, RewardProductIDs: []string{"p1"}, IsActive: true}
	}
	conds := []LoyaltyCondition{
		cond("gift", "birthday", "product_reward", 0),
		cond("bonus", "birthday", "set_points", 100),
		cond("double", "birthday", "multiply_points", 2),
		cond("annual", "anniversary", "product_reward", 0),
		cond("monthly", "spending_threshold", "product_reward", 0),
	}
	spend := 1.0
	conds[4].MinimumSpend = &spend
	ctx := EvalContext{Total: 1000, BasePoints: 10, SaleDate: day(2027, time.March, 1),
		Customer: EvalCustomer{Birthday: &born, Anniversary: &born, VisitCount: 3}}
	applied := func(o LoyaltyOutcome) map[string]bool {
		out := map[string]bool{}
		for _, a := range o.Applied {
			out[a.ConditionID] = true
		}
		return out
	}

	free := EvaluateLoyalty(conds, ctx)
	if got := applied(free); !got["gift"] || !got["annual"] || len(free.AlreadyTaken) != 0 {
		t.Fatalf("nothing taken: applied=%v taken=%v", got, free.AlreadyTaken)
	}
	ctx.YearlyGiftTaken = map[string]bool{"birthday": true}
	out := EvaluateLoyalty(conds, ctx)
	got := applied(out)
	if got["gift"] || !out.AlreadyTaken["gift"] {
		t.Errorf("birthday gift: applied=%v taken=%v", got, out.AlreadyTaken)
	}
	if !got["annual"] || !got["monthly"] || out.AlreadyTaken["annual"] || out.AlreadyTaken["monthly"] {
		t.Errorf("other gifts: applied=%v taken=%v", got, out.AlreadyTaken)
	}
	if !got["bonus"] || !got["double"] || out.FlatBonus != 100 || out.BestMultiplier != 2 {
		t.Errorf("birthday points: applied=%v bonus=%d multiplier=%v", got, out.FlatBonus, out.BestMultiplier)
	}
}
