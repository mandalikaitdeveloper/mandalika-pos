package service

import (
	"fmt"
	"go/ast"
	"go/parser"
	"go/token"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

func TestJudgeGifts(t *testing.T) {
	reward := func(id string) AppliedCondition {
		return AppliedCondition{ConditionID: id, RewardType: "product_reward", RewardProductIDs: []string{"P1"}}
	}
	applied := []AppliedCondition{reward("c1"), reward("c2"), {ConditionID: "pts", RewardType: "set_points"}}
	loyal := func(condition, product string, qty int) OrderItem {
		return OrderItem{IsReward: true, RewardConditionID: condition, ProductID: product, Quantity: qty}
	}
	named := func(mark string, proven bool) OrderItem {
		return OrderItem{IsReward: true, RewardPromotionID: "promo", Quantity: 1, giftMark: mark, giftProven: proven}
	}
	taken := map[string]bool{"used": true}
	for name, c := range map[string]struct {
		items  []OrderItem
		gone   bool
		reason string
		earned []int
	}{
		"no gift line":                {items: []OrderItem{{ProductID: "P1", Quantity: 1}}},
		"proven promo gift":           {items: []OrderItem{named("", true)}},
		"promo gift with its mark":    {items: []OrderItem{named(GiftMarkPriceDiffers, true)}, reason: GiftMarkPriceDiffers},
		"promo gift nobody looked at": {items: []OrderItem{named("", false)}, reason: GiftMarkPromoMismatch},
		"no reason":                   {items: []OrderItem{{IsReward: true, Quantity: 1}}, reason: GiftMarkNoReason},
		"earned":                      {items: []OrderItem{loyal("c1", "P1", 1)}, earned: []int{0}},
		"earned, sold at a price": {items: []OrderItem{{IsReward: true, RewardConditionID: "c1", ProductID: "P1", Quantity: 1,
			Price: 5000, Subtotal: 5000}}, reason: GiftMarkPriceDiffers, earned: []int{0}},
		"unknown condition":        {items: []OrderItem{loyal("c9", "P1", 1)}, reason: GiftMarkLoyalty},
		"condition without a gift": {items: []OrderItem{loyal("pts", "P1", 1)}, reason: GiftMarkLoyalty},
		"item not on the menu":     {items: []OrderItem{loyal("c1", "P2", 1)}, reason: GiftMarkLoyalty},
		"quantity two":             {items: []OrderItem{loyal("c1", "P1", 2)}, reason: GiftMarkLoyalty},
		"one condition twice": {items: []OrderItem{loyal("c1", "P1", 1), loyal("c1", "P1", 1), loyal("c2", "P1", 1)},
			reason: GiftMarkLoyalty, earned: []int{0, 2}},
		"yearly gift already taken": {items: []OrderItem{loyal("used", "P1", 1)}, reason: GiftMarkYearlyTaken},
		"taken, customer gone":      {items: []OrderItem{loyal("used", "P1", 1)}, gone: true, reason: GiftMarkCustomerGone},
		"customer gone":             {items: []OrderItem{loyal("c9", "P1", 1)}, gone: true, reason: GiftMarkCustomerGone},
		"customer gone, no loyalty": {items: []OrderItem{{IsReward: true, Quantity: 1}}, gone: true, reason: GiftMarkNoReason},
		"a promo gift that also proves a condition": {items: []OrderItem{{IsReward: true, RewardPromotionID: "promo",
			RewardConditionID: "c1", ProductID: "P1", Quantity: 1, giftProven: true}}, earned: []int{0}},
		"each token once, in line order": {
			items:  []OrderItem{{IsReward: true}, named(GiftMarkPromoInactive, false), {IsReward: true}},
			reason: GiftMarkNoReason + "," + GiftMarkPromoInactive},
	} {
		reason, earned := judgeGifts(c.items, applied, c.gone, taken)
		var lines []int
		for i := range c.items {
			if _, ok := earned[i]; ok {
				lines = append(lines, i)
			}
		}
		if reason != c.reason || !reflect.DeepEqual(lines, c.earned) {
			t.Errorf("%s: reason %q earned %v, want %q %v", name, reason, lines, c.reason, c.earned)
		}
	}
}

func TestWithSentGiftGroups(t *testing.T) {
	const (
		key   = "bxgy:00000000-0000-4000-8000-000000000001:1"
		other = "bxgy:00000000-0000-4000-8000-000000000002:1"
		spin  = "spin:00000000-0000-4000-8000-000000000003:1"
	)
	paid := func(sent string) OrderItem { return OrderItem{SentRefundGroup: sent} }
	free := func(sent string) OrderItem {
		return OrderItem{IsReward: true, RewardPromotionID: "promo", SentRefundGroup: sent}
	}
	proven := free(key)
	proven.giftProven = true
	prize := free(spin)
	prize.spinPrize = true
	piece := OrderItem{BundleGroup: 1, SentRefundGroup: key}
	for name, c := range map[string]struct {
		items        []OrderItem
		groups, want []string
	}{
		"lines of the same key": {
			items: []OrderItem{paid(key), paid(""), free(key)}, groups: []string{"", "", ""}, want: []string{key, "", key}},
		"a key of another shape": {
			items: []OrderItem{paid("x"), free("x")}, groups: []string{"", ""}, want: []string{"", ""}},
		"a confirmed gift is left to the server": {
			items: []OrderItem{paid(key), proven}, groups: []string{"", ""}, want: []string{"", ""}},
		"a spin prize is left to the server": {
			items: []OrderItem{paid(spin), prize}, groups: []string{"", ""}, want: []string{"", ""}},
		"a loyalty gift names no promotion": {
			items: []OrderItem{paid(key), {IsReward: true, SentRefundGroup: key}}, groups: []string{"", ""}, want: []string{"", ""}},
		// The server's group of the confirmed gift holds the paid line, and one line that did not send the key.
		"a server group moves along whole": {
			items:  []OrderItem{paid(key), paid(""), proven, free(key)},
			groups: []string{other, other, other, ""}, want: []string{key, key, key, key}},
		"a bundle keeps its own group": {
			items: []OrderItem{piece, paid(key), free(key)}, groups: []string{"set:1", "", ""}, want: []string{"set:1", key, key}},
		"a spin key takes every bundle line": {
			items:  []OrderItem{{BundleGroup: 1}, {BundleGroup: 2}, paid(""), free(spin)},
			groups: []string{"set:1", "set:2", "", ""}, want: []string{spin, spin, "", spin}},
	} {
		before := append([]string(nil), c.groups...)
		if got := withSentGiftGroups(c.items, c.groups); !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %v, want %v", name, got, c.want)
		}
		if !reflect.DeepEqual(c.groups, before) {
			t.Errorf("%s: the groups given in were changed", name)
		}
	}
}

// Every gift mark the server can write is carried over by a Backoffice correction, so a new one has
// to be listed there.
func TestWithCopiedGiftMarks(t *testing.T) {
	declared := []string{GiftMarkPromoInactive, GiftMarkPromoMismatch, GiftMarkPriceDiffers, GiftMarkNoReason,
		GiftMarkLoyalty, GiftMarkCustomerGone, GiftMarkYearlyTaken}
	for _, mark := range declared {
		if got := withCopiedGiftMarks("", mark); got != mark {
			t.Errorf("%s is left behind", mark)
		}
	}
	parsed, err := parser.ParseFile(token.NewFileSet(), "sale_marks.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	found := 0
	ast.Inspect(parsed, func(n ast.Node) bool {
		if spec, ok := n.(*ast.ValueSpec); ok && strings.HasPrefix(spec.Names[0].Name, "GiftMark") {
			found++
		}
		return true
	})
	if found != len(declared) {
		t.Errorf("%d gift marks declared, %d tested", found, len(declared))
	}
	for _, c := range []struct{ judged, replaced, want string }{
		{"", "", ""},
		{"", "gift_no_reason,something_else,gift_customer_gone", "gift_no_reason,gift_customer_gone"},
		{"gift_price_differs", "gift_loyalty_unproven,gift_price_differs", "gift_price_differs,gift_loyalty_unproven"},
		{"gift_promo_mismatch", "gift_promo_mismatch", "gift_promo_mismatch"},
	} {
		if got := withCopiedGiftMarks(c.judged, c.replaced); got != c.want {
			t.Errorf("%q + %q = %q, want %q", c.judged, c.replaced, got, c.want)
		}
	}
}

// Every discount reason the server can write is carried over by a Backoffice correction, so a new one
// has to be listed there. The note on points carries numbers and belongs to one correction.
func TestCopiedDiscountMarks(t *testing.T) {
	declared := []string{warnPromoNotReproduced, PointsMarkUnconfirmed}
	for _, file := range []string{"promo_validate.go", "setbundle.go"} {
		parsed, err := parser.ParseFile(token.NewFileSet(), file, nil, 0)
		if err != nil {
			t.Fatal(err)
		}
		ast.Inspect(parsed, func(n ast.Node) bool {
			spec, ok := n.(*ast.ValueSpec)
			if !ok || spec.Type == nil || fmt.Sprint(spec.Type) != "PromoViolation" {
				return true
			}
			for _, v := range spec.Values {
				mark, err := strconv.Unquote(v.(*ast.BasicLit).Value)
				if err != nil {
					t.Fatal(err)
				}
				declared = append(declared, mark)
			}
			return true
		})
	}
	if len(declared) < 20 {
		t.Fatalf("only %d reasons found: %v", len(declared), declared)
	}
	for _, mark := range declared {
		if got := withCopiedMarks("", mark, copiedDiscountMarks); got != mark {
			t.Errorf("%s is left behind", mark)
		}
	}
	const note = "points_shortfall (diminta 50, dipakai 0)"
	for _, c := range []struct{ found, replaced, want string }{
		{"", "", ""},
		{"", "expired," + note + ",clock_skew", "expired,clock_skew"},
		{"", note, ""},
		{note, "expired", note + ",expired"},
		{"expired", "expired,not_found", "expired,not_found"},
	} {
		if got := withCopiedMarks(c.found, c.replaced, copiedDiscountMarks); got != c.want {
			t.Errorf("%q + %q = %q, want %q", c.found, c.replaced, got, c.want)
		}
	}
}

// The units of a replaced sale cover all the lines asked for, or none.
func TestSoldGiftsTake(t *testing.T) {
	line := OrderItem{RewardPromotionID: "promo", ProductID: "AB", VariantSize: "50ml", Price: 100.4, Quantity: 1}
	sold := soldGifts{{"promo", "ab", "50ml", 100}: 2}
	other := line
	other.Price = 101
	for name, c := range map[string]struct {
		lines []OrderItem
		want  bool
	}{"another price": {[]OrderItem{line, other}, false}, "too many": {[]OrderItem{line, line, line}, false}} {
		if got := sold.take(c.lines...); got != c.want {
			t.Errorf("%s: %v", name, got)
		}
	}
	if !sold.take(line, line) || sold.take(line) {
		t.Error("the two units are not used up exactly once")
	}
	if soldGifts(nil).take(line) {
		t.Error("a sale that replaces nothing covers a line")
	}
}
