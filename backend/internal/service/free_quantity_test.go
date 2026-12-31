package service

import (
	"slices"
	"testing"
)

// freeSale builds the sale lines the way createOrderCore does: the count reads the order lines and their priced twins.
func freeSale(lines []LineItem) ([]OrderItem, PricingInput) {
	items := make([]OrderItem, len(lines))
	for i, l := range lines {
		items[i] = OrderItem{ProductID: l.ProductID, VariantSize: l.VariantSize, Price: l.Price, Quantity: l.Quantity,
			Subtotal: l.Subtotal, IsReward: l.IsReward}
	}
	return items, PricingInput{Items: lines}
}

func TestFreeQuantities(t *testing.T) {
	line := func(pid string, price float64, qty int) LineItem { return bxgyItem(pid, "M", price, qty) }
	gift := func(pid string, price float64, qty int) LineItem {
		l := line(pid, price, qty)
		l.IsReward = true
		return l
	}
	piece := func(pid string, price float64) LineItem {
		l := line(pid, price, 1)
		l.InBundle = true
		return l
	}
	bogo := func(scope ...string) PromoSpec {
		return PromoSpec{Kind: DiscountPercentage, IsBOGO: true, ApplicableProductIDs: scope}
	}
	pct := func(v float64, scope ...string) PromoSpec {
		return PromoSpec{Kind: DiscountPercentage, Value: v, ApplicableProductIDs: scope}
	}
	fixed := func(v float64, scope ...string) PromoSpec {
		return PromoSpec{Kind: DiscountFixed, Value: v, ApplicableProductIDs: scope}
	}
	bxgy := func(buy, get int, kind DiscountKind, value float64, most int) PromoSpec {
		return PromoSpec{Kind: DiscountBuyXGetY, BXGY: &BXGYConfig{BuyQuantity: buy, GetQuantity: get,
			GetDiscountKind: kind, GetDiscountValue: value, MaxApplications: most}}
	}
	tier100 := PromoSpec{Kind: DiscountTiered, Tiered: &TieredConfig{Tiers: []Tier{{MinSubtotal: 1, Kind: DiscountPercentage, Value: 100}}}}
	const p = 100000.0

	cases := []struct {
		name   string
		lines  []LineItem
		promos []PromoSpec
		want   []int
	}{
		{"BOGO on 2 units", []LineItem{line("a", p, 2)}, []PromoSpec{bogo()}, []int{1}},
		{"BOGO frees one unit per sale", []LineItem{line("a", p, 6)}, []PromoSpec{bogo()}, []int{1}},
		{"buy 2 get 1", []LineItem{line("a", p, 3)}, []PromoSpec{bxgy(2, 1, DiscountPercentage, 100, 0)}, []int{1}},
		{"buy 1 get 1 on 6 units", []LineItem{line("a", p, 6)}, []PromoSpec{bxgy(1, 1, DiscountPercentage, 100, 0)}, []int{3}},
		{"buy 1 get 1 once", []LineItem{line("a", p, 6)}, []PromoSpec{bxgy(1, 1, DiscountPercentage, 100, 1)}, []int{1}},
		{"get at half price", []LineItem{line("a", p, 2)}, []PromoSpec{bxgy(1, 1, DiscountPercentage, 50, 0)}, []int{0}},
		{"fixed saving of the whole price", []LineItem{line("a", p, 2)}, []PromoSpec{bxgy(1, 1, DiscountFixed, p, 0)}, []int{1}},
		{"fixed saving below the price", []LineItem{line("a", p, 2)}, []PromoSpec{bxgy(1, 1, DiscountFixed, p-1, 0)}, []int{0}},
		{"equal prices: the lower line", []LineItem{line("a", p, 1), line("b", p, 1)}, []PromoSpec{bogo()}, []int{1, 0}},
		{"the cheaper line", []LineItem{line("a", p, 1), line("b", p-1, 1)}, []PromoSpec{bogo()}, []int{0, 1}},
		{"BOGO limited to a product", []LineItem{line("a", 1, 2), line("b", p, 2)}, []PromoSpec{bogo("b")}, []int{0, 1}},

		{"gift lines at Rp0", []LineItem{line("a", p, 1), gift("b", 0, 2), gift("c", 0, 1)}, nil, []int{0, 2, 1}},
		{"a gift with a price", []LineItem{line("a", p, 1), gift("b", 5000, 1)}, nil, []int{0, 0}},
		{"Rp0 without a gift flag", []LineItem{line("a", 0, 1), line("b", p, 1)}, nil, []int{0, 0}},
		{"Rp0 without a gift flag picked by a BOGO", []LineItem{line("a", 0, 1), line("b", p, 1)}, []PromoSpec{bogo()}, []int{0, 0}},

		{"100 percent on one product", []LineItem{line("a", p, 2), line("b", p, 1)}, []PromoSpec{pct(100, "a")}, []int{2, 0}},
		{"tier of 100 percent", []LineItem{line("a", p, 1), line("b", p, 2)}, []PromoSpec{tier100}, []int{1, 2}},
		{"fixed above the total", []LineItem{line("a", p, 1), line("b", p, 2)}, []PromoSpec{fixed(10 * p)}, []int{1, 2}},
		{"50 and 50 percent", []LineItem{line("a", p, 1), line("b", p, 2)}, []PromoSpec{pct(50), pct(50)}, []int{1, 2}},
		{"99 percent", []LineItem{line("a", p, 1)}, []PromoSpec{pct(99)}, []int{0}},
		{"a gift with a price in a free cart", []LineItem{line("a", p, 1), gift("b", 5000, 1)}, []PromoSpec{pct(100)}, []int{1, 1}},

		{"two BOGOs on one line", []LineItem{line("a", p, 3)}, []PromoSpec{bogo(), bogo()}, []int{2}},
		{"two BOGOs on two lines", []LineItem{line("a", p, 1), line("b", p, 1)}, []PromoSpec{bogo(), bogo()}, []int{1, 1}},
		{"two BOGOs, one cheapest unit", []LineItem{line("a", p, 1), line("b", p+1, 1)}, []PromoSpec{bogo(), bogo()}, []int{1, 0}},
		{"BOGO and 100 percent", []LineItem{line("a", p, 2)}, []PromoSpec{bogo(), pct(100)}, []int{2}},
		{"BOGO then half price on one bottle", []LineItem{line("b", p, 1), line("a", p, 1)}, []PromoSpec{bogo(), pct(50, "a")}, []int{1, 0}},
		{"half price on one bottle then BOGO", []LineItem{line("b", p, 1), line("a", p, 1)}, []PromoSpec{pct(50, "a"), bogo()}, []int{1, 0}},
		{"BOGO then half price on the first line", []LineItem{line("a", p, 1), line("b", p, 1)}, []PromoSpec{bogo(), pct(50, "a")}, []int{1, 0}},
		{"BOGO next to a free bottle", []LineItem{line("a", p, 1), line("b", p, 1), line("c", p, 1)}, []PromoSpec{pct(100, "a"), bogo()}, []int{1, 1, 0}},
		{"BOGO before a free bottle", []LineItem{line("a", p, 1), line("b", p, 1), line("c", p, 1)}, []PromoSpec{bogo(), pct(100, "a")}, []int{1, 1, 0}},
		{"promos reach the subtotal together", []LineItem{line("a", p, 1), line("b", p, 1)}, []PromoSpec{fixed(p), bogo()}, []int{1, 1}},

		// A freed unit takes only its own share of a line that another promotion already lowered.
		{"BOGO and half price, two on a line", []LineItem{line("a", p, 2), line("b", p, 1)}, []PromoSpec{pct(50), bogo()}, []int{1, 0}},
		{"BOGO and half price, the single first", []LineItem{line("b", p, 1), line("a", p, 2)}, []PromoSpec{pct(50), bogo()}, []int{1, 0}},
		{"BOGO and half price, one per line", []LineItem{line("a", p, 1), line("a", p, 1), line("b", p, 1)}, []PromoSpec{pct(50), bogo()}, []int{1, 0, 0}},
		{"BOGO and half price, three lines", []LineItem{line("a", p, 2), line("b", p, 1), line("c", p, 1)}, []PromoSpec{pct(50), bogo()}, []int{1, 0, 0}},
		{"buy 1 get 1 and half price", []LineItem{line("a", p, 4), line("b", p, 1)}, []PromoSpec{pct(50), bxgy(1, 1, DiscountPercentage, 100, 0)}, []int{2, 0}},
		{"two halves make one bottle free", []LineItem{line("a", p, 1), line("b", p, 1)}, []PromoSpec{pct(50), bxgy(1, 1, DiscountPercentage, 50, 0)}, []int{1, 0}},
		{"two halves on one line", []LineItem{line("a", p, 2), line("b", p, 2)}, []PromoSpec{pct(50), bxgy(2, 2, DiscountPercentage, 50, 0)}, []int{2, 0}},
		{"two halves, four single lines", []LineItem{line("a", p, 1), line("a", p, 1), line("b", p, 1), line("b", p, 1)}, []PromoSpec{pct(50), bxgy(2, 2, DiscountPercentage, 50, 0)}, []int{1, 1, 0, 0}},
		{"the next line must be in the promo", []LineItem{line("a", p, 1), line("b", p, 1), line("c", p, 1)}, []PromoSpec{pct(100, "a"), bogo("a", "c")}, []int{1, 0, 1}},
		{"no unit left on a line with a rupiah to pay", []LineItem{line("a", 100.4, 2)}, []PromoSpec{bogo(), bogo(), bogo()}, []int{2}},

		{"bundle pieces", []LineItem{piece("a", p), piece("b", 1000), piece("c", 500)}, []PromoSpec{bogo(), pct(50)}, []int{0, 0, 0}},
		{"no promotion", []LineItem{line("a", p, 2)}, nil, []int{0}},
	}
	for _, c := range cases {
		items, pin := freeSale(c.lines)
		pin.Promos = c.promos
		if got := freeQuantities(items, pin); !slices.Equal(got, c.want) {
			t.Errorf("%s: free = %v, want %v", c.name, got, c.want)
		}
		if !slices.EqualFunc(pin.Promos, c.promos, func(a, b PromoSpec) bool { return a.Kind == b.Kind && a.IsBOGO == b.IsBOGO }) {
			t.Errorf("%s: the promotions of the sale changed", c.name)
		}
	}
}

func TestFreeQuantitiesLeavesOutTheManualDiscount(t *testing.T) {
	items, pin := freeSale([]LineItem{bxgyItem("a", "M", 100000, 1)})
	pin.ManualDiscount, pin.ManualKind = 100, DiscountPercentage
	if got := freeQuantities(items, pin); !slices.Equal(got, []int{0}) {
		t.Fatalf("free = %v, want [0]", got)
	}
}

// A line rebuilt from a replaced sale: a gift stays one, and a stored number wins over a new count.
func TestFreeQuantitiesOfRebuiltLines(t *testing.T) {
	items, pin := freeSale([]LineItem{bxgyItem("a", "M", 100000, 2), bxgyItem("b", "M", 100000, 2), bxgyItem("c", "M", 0, 1)})
	pin.Promos = []PromoSpec{{Kind: DiscountPercentage, IsBOGO: true}}
	items[2].soldAsGift, pin.Items[2].IsReward = true, true
	if got := freeQuantities(items, pin); !slices.Equal(got, []int{1, 0, 1}) {
		t.Fatalf("counted = %v, want [1 0 1]", got)
	}
	zero, one, nine := 0, 1, 9
	items[0].keptFree, items[1].keptFree, items[2].keptFree = &zero, &one, &nine
	if got := freeQuantities(items, pin); !slices.Equal(got, []int{0, 1, 1}) {
		t.Fatalf("kept = %v, want [0 1 1]", got)
	}
	minus := -1
	items[0].keptFree = &minus
	if got := freeQuantities(items, pin); got[0] != 0 {
		t.Fatalf("a stored number below 0 = %d, want 0", got[0])
	}
}
