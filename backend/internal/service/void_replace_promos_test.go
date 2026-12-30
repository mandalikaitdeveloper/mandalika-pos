package service

import (
	"reflect"
	"testing"
)

func TestMarkRewardLines(t *testing.T) {
	const promo = "p1"
	item := func(product string, qty int, price float64) OrderItem {
		return OrderItem{ProductID: product, VariantSize: "std", Quantity: qty, Price: price, Subtotal: price * float64(qty)}
	}
	grant := func(product string, units int) rewardGrantUnits {
		return rewardGrantUnits{PromotionID: promo, ProductID: product, VariantSize: "std", Units: units}
	}
	flagged := func(items []OrderItem) []bool {
		out := make([]bool, len(items))
		for i, it := range items {
			out[i] = it.IsReward && it.RewardPromotionID == promo
		}
		return out
	}

	t.Run("flags the cheaper line of the same product, not the paid anchor", func(t *testing.T) {
		items := []OrderItem{item("X", 2, 100000), item("X", 1, 0)}
		got, unrecovered := markRewardLines(items, []string{"bxgy:p1:1", "bxgy:p1:1"}, []rewardGrantUnits{grant("X", 1)})
		if len(unrecovered) != 0 || !reflect.DeepEqual(flagged(got), []bool{false, true}) {
			t.Fatalf("flagged %v unrecovered %v", flagged(got), unrecovered)
		}
		if items[1].IsReward {
			t.Fatal("the caller's slice was mutated")
		}
	})

	t.Run("a line outside the promotion group is never flagged", func(t *testing.T) {
		items := []OrderItem{item("X", 1, 0), item("X", 1, 0)}
		got, unrecovered := markRewardLines(items, []string{"", "bxgy:p1:1"}, []rewardGrantUnits{grant("X", 1)})
		if len(unrecovered) != 0 || !reflect.DeepEqual(flagged(got), []bool{false, true}) {
			t.Fatalf("flagged %v unrecovered %v", flagged(got), unrecovered)
		}
	})

	t.Run("bundle-freed lines are found through the bundle group", func(t *testing.T) {
		items := []OrderItem{item("X", 1, 80000)}
		got, unrecovered := markRewardLines(items, []string{"bundle:p1:1"}, []rewardGrantUnits{grant("X", 1)})
		if len(unrecovered) != 0 || !flagged(got)[0] {
			t.Fatalf("flagged %v unrecovered %v", flagged(got), unrecovered)
		}
	})

	t.Run("a grant that cannot be covered exactly is reported and leaves the lines plain", func(t *testing.T) {
		items := []OrderItem{item("X", 3, 0)} // one line of 3 cannot be split to cover 2 units
		got, unrecovered := markRewardLines(items, []string{"bxgy:p1:1"}, []rewardGrantUnits{grant("X", 2)})
		if len(unrecovered) != 1 || flagged(got)[0] {
			t.Fatalf("flagged %v unrecovered %v", flagged(got), unrecovered)
		}
	})

	t.Run("several reward lines cover a grant of several units", func(t *testing.T) {
		items := []OrderItem{item("X", 1, 0), item("X", 2, 0)}
		got, unrecovered := markRewardLines(items, []string{"bxgy:p1:1", "bxgy:p1:1"}, []rewardGrantUnits{grant("X", 3)})
		if len(unrecovered) != 0 || !reflect.DeepEqual(flagged(got), []bool{true, true}) {
			t.Fatalf("flagged %v unrecovered %v", flagged(got), unrecovered)
		}
	})
}

// Without a price to go by, the cheapest line takes the grant: the reward is priced below its anchor.
func TestMarkRewardLinesCheapestFirst(t *testing.T) {
	line := func(named string, price float64) OrderItem {
		return OrderItem{ProductID: "X", VariantSize: "std", Quantity: 1, Price: price, Subtotal: price, storedPromo: named}
	}
	for name, named := range map[string]string{"lines without a name": "", "named lines at another price than the grant's": "p1"} {
		got, _ := markRewardLines([]OrderItem{line(named, 100000), line(named, 40000)}, []string{"bundle:p1:1", "bundle:p1:1"},
			[]rewardGrantUnits{{PromotionID: "p1", ProductID: "X", VariantSize: "std", Units: 1, Prices: map[int64]int{50000: 1}}})
		if got[0].IsReward || !got[1].IsReward {
			t.Errorf("%s: gifts = %v %v", name, got[0].IsReward, got[1].IsReward)
		}
	}
}

// A grant goes to a named line at its price, for as many units as were granted at that price.
func TestMarkRewardLinesByGrantPrice(t *testing.T) {
	line := func(price float64, qty int) OrderItem {
		return OrderItem{ProductID: "X", VariantSize: "std", Quantity: qty, Price: price, Subtotal: price * float64(qty), storedPromo: "p1"}
	}
	for name, c := range map[string]struct {
		items  []OrderItem
		prices map[int64]int
		units  int
		want   []bool
	}{
		"before a cheaper line":        {[]OrderItem{line(20000, 2), line(0, 1)}, map[int64]int{20000: 2}, 2, []bool{true, false}},
		"the line keeps its price":     {[]OrderItem{line(20000, 1), line(0, 1)}, map[int64]int{20000: 1}, 1, []bool{true, false}},
		"each price for its own units": {[]OrderItem{line(0, 1), line(0, 1), line(20000, 1)}, map[int64]int{0: 1, 20000: 1}, 2, []bool{true, false, true}},
	} {
		got, unrecovered := markRewardLines(c.items, make([]string, len(c.items)),
			[]rewardGrantUnits{{PromotionID: "p1", ProductID: "X", VariantSize: "std", Units: c.units, Prices: c.prices}})
		var gifts []bool
		for _, it := range got {
			gifts = append(gifts, it.IsReward)
		}
		if len(unrecovered) != 0 || !reflect.DeepEqual(gifts, c.want) {
			t.Errorf("%s: gifts = %v (unrecovered %v), want %v", name, gifts, unrecovered, c.want)
		}
	}
}

// A line that names its promotion belongs to that one, whatever group it is stored under.
func TestMarkRewardLinesByName(t *testing.T) {
	line := func(named string, price float64) OrderItem {
		return OrderItem{ProductID: "X", VariantSize: "std", Quantity: 1, Price: price, Subtotal: price, storedPromo: named}
	}
	grant := []rewardGrantUnits{{PromotionID: "p1", ProductID: "X", VariantSize: "std", Units: 1}}
	for name, c := range map[string]struct {
		items  []OrderItem
		groups []string
		want   int // the line that takes the grant, -1 for none
	}{
		"stored under another promotion's group": {[]OrderItem{line("", 0), line("p1", 0)}, []string{"bxgy:p2:1", "bxgy:p2:1"}, 1},
		"another promotion's line in this group": {[]OrderItem{line("p2", 0)}, []string{"bxgy:p1:1"}, -1},
		"named before a cheaper line without a name": {[]OrderItem{line("", 100000), line("p1", 110000)},
			[]string{"bundle:p1:1", "bundle:p1:1"}, 1},
		"its own group before a cheaper line without one": {[]OrderItem{line("p1", 0), line("p1", 5000)},
			[]string{"", "bxgy:p1:1"}, 1},
	} {
		got, unrecovered := markRewardLines(c.items, c.groups, grant)
		taken := -1
		for i := range got {
			if got[i].IsReward && got[i].RewardPromotionID == "p1" {
				taken = i
			}
		}
		if taken != c.want || (len(unrecovered) == 0) != (c.want >= 0) {
			t.Errorf("%s: line %d, unrecovered %v; want line %d", name, taken, unrecovered, c.want)
		}
	}
}

// The price of a grant puts a line first only when the line names the promotion and no more units
// than were granted at it.
func TestMarkRewardLinesPriceFirst(t *testing.T) {
	line := func(named string, qty int, price float64) OrderItem {
		return OrderItem{ProductID: "X", VariantSize: "std", Quantity: qty, Price: price, storedPromo: named}
	}
	for name, c := range map[string]struct {
		items []OrderItem
		units int
		at    map[int64]int
		want  []bool
	}{
		"a line of more units than were granted at its price": {[]OrderItem{line("p1", 2, 0), line("p1", 1, 0), line("p1", 2, 20000)},
			3, map[int64]int{0: 1, 20000: 2}, []bool{false, true, true}},
		"a line without the name at the grant's price": {[]OrderItem{line("", 1, 0), line("p1", 1, 20000)},
			1, map[int64]int{0: 1}, []bool{false, true}},
	} {
		groups := make([]string, len(c.items))
		for i := range groups {
			groups[i] = "bxgy:p1:1"
		}
		got, unrecovered := markRewardLines(c.items, groups,
			[]rewardGrantUnits{{PromotionID: "p1", ProductID: "X", VariantSize: "std", Units: c.units, Prices: c.at}})
		var gifts []bool
		for _, it := range got {
			gifts = append(gifts, it.IsReward)
		}
		if len(unrecovered) != 0 || !reflect.DeepEqual(gifts, c.want) {
			t.Errorf("%s: gifts = %v (unrecovered %v), want %v", name, gifts, unrecovered, c.want)
		}
	}
}

// Every line that named a promotion is a gift again, except of a promotion whose grant was lost.
func TestRestoreGiftLines(t *testing.T) {
	items := []OrderItem{{storedPromo: "p1", IsReward: true, RewardPromotionID: "p1"}, {storedPromo: "p1"},
		{storedPromo: "lost"}, {}}
	got := restoreGiftLines(items, []rewardGrantUnits{{PromotionID: "lost"}})
	for i, want := range []struct{ gift, hadGrant bool }{{true, true}, {true, false}, {false, false}, {false, false}} {
		if got[i].IsReward != want.gift || got[i].hadGrant != want.hadGrant {
			t.Errorf("line %d: gift %v had a grant %v, want %v", i, got[i].IsReward, got[i].hadGrant, want)
		}
	}
	if items[1].IsReward {
		t.Error("the caller's slice was changed")
	}
}

func TestBreakdownLabels(t *testing.T) {
	raw := []byte(`[{"label":"Diskon Manual","kind":"fixed","value":2000,"amount":2000},
	  {"label":"Promo 10","kind":"percentage","value":10,"amount":30000},
	  {"label":"HEMAT","kind":"fixed","value":5000,"amount":5000},
	  {"label":"Gratis","kind":"buy_x_get_y","value":0,"amount":0}]`)
	got := breakdownLabels(raw, []string{"HEMAT"})
	if !reflect.DeepEqual(got, []string{"Promo 10"}) {
		t.Fatalf("labels = %v, want only the promotion that took money off", got)
	}
	for _, bad := range [][]byte{nil, []byte(`null`), []byte(`{"a":1}`), []byte(`not json`)} {
		if got := breakdownLabels(bad, nil); len(got) != 0 {
			t.Fatalf("%q -> %v, want none", bad, got)
		}
	}
}

// A10: new optional stamps on breakdown rows must not disturb label recovery.
func TestBreakdownLabelsIgnoreVersionStamps(t *testing.T) {
	raw := []byte(`[{"label":"Sale 10","kind":"percentage","value":10,"amount":10000,"promotionId":"p1","promotionVersion":3},
		{"label":"HEMAT","kind":"fixed","value":5000,"amount":5000,"codeVersion":2}]`)
	got := breakdownLabels(raw, []string{"HEMAT"})
	if len(got) != 1 || got[0] != "Sale 10" {
		t.Fatalf("breakdownLabels = %v, want [Sale 10]", got)
	}
}

// A spin wheel prize carries refund group "spin:<promo>:1". Spin grants are recorded in promo_reward_grants,
// but markRewardLines only recovers bxgy:/bundle: groups, so a Backoffice replacement cannot recover the prize
// as a reward line: the grant comes back unrecovered and the prize stays a plain Rp0 line (flagged
// promo_not_reproduced).
func TestMarkRewardLinesIgnoresSpinGroup(t *testing.T) {
	items := []OrderItem{{ProductID: "X", VariantSize: "std", Quantity: 1, Price: 0}}
	grant := rewardGrantUnits{PromotionID: "S", ProductID: "X", VariantSize: "std", Units: 1}
	got, unrecovered := markRewardLines(items, []string{"spin:S:1"}, []rewardGrantUnits{grant})
	if got[0].IsReward || got[0].RewardPromotionID != "" {
		t.Fatalf("spin line flagged as reward: %+v", got[0])
	}
	if len(unrecovered) != 1 || !reflect.DeepEqual(unrecovered[0], grant) {
		t.Fatalf("unrecovered = %v, want the grant", unrecovered)
	}
}
