package service

import (
	"slices"
	"testing"
	"time"
)

func TestItemPrices(t *testing.T) {
	now := time.Date(2026, 12, 31, 12, 0, 0, 0, time.UTC)
	day := func(n int) time.Time { return now.AddDate(0, 0, n) }
	at := func(n int) *time.Time { d := day(n); return &d }
	price := func(v float64) *float64 { return &v }
	general := func(id string, v float64) namedPrice { return namedPrice{variantID: id, price: v} }
	// ended is the general price of a variant, outletEnded the outlet's own price, valid until day n.
	ended := func(id string, v float64, n int) endedPrice {
		return endedPrice{variantID: id, price: &v, until: day(n)}
	}
	outletEnded := func(v *float64, n int) endedPrice { return endedPrice{price: v, until: day(n)} }

	// 80000 until day -20, 90000 until day -10, 100000 today.
	changed := itemPrices{general: []namedPrice{general("a", 100000)}, ended: []endedPrice{ended("a", 80000, -20), ended("a", 90000, -10)}}
	// The outlet had no price of its own until day -20, then 70000 until day -10, and none since.
	outlet := itemPrices{general: []namedPrice{general("a", 100000)},
		ended: []endedPrice{outletEnded(nil, -20), outletEnded(price(70000), -10)}}
	ownNow := itemPrices{general: []namedPrice{general("a", 100000)}, own: price(60000), ended: []endedPrice{outletEnded(nil, -20)}}
	twice := itemPrices{general: []namedPrice{general("a", 70000), general("b", 85000)}, ended: []endedPrice{ended("b", 80000, -10)}}
	// The size was renamed away or its variant removed on day -10: only the history knows it.
	gone := itemPrices{ended: []endedPrice{ended("a", 50000, -10)}}
	goneOwn := itemPrices{ended: []endedPrice{outletEnded(price(45000), -10), ended("a", 50000, -10)}}
	// A price left behind for a size that has no variant is no price.
	orphan := itemPrices{own: price(45000)}
	// Rp0 until day -20, then 50000 until day -10, 60000 today.
	fromZero := itemPrices{general: []namedPrice{general("a", 60000)}, ended: []endedPrice{ended("a", 0, -20), ended("a", 50000, -10)}}
	zeroThenOutlet := itemPrices{general: []namedPrice{general("a", 60000)},
		ended: []endedPrice{ended("a", 0, -10), outletEnded(price(40000), -10)}}
	ownZero := itemPrices{general: []namedPrice{general("a", 60000)}, ended: []endedPrice{outletEnded(price(0), -10)}}
	zeroToday := itemPrices{general: []namedPrice{general("a", 0)}, ended: []endedPrice{ended("a", 100000, -10)}}
	// The general price is Rp0, and since day -10 the outlet has a price of its own.
	zeroOwnSince := itemPrices{general: []namedPrice{general("a", 0)}, own: price(50000), ended: []endedPrice{outletEnded(nil, -10)}}
	// The size was removed on day -10 and added again: the removed variant comes first, whatever the ids.
	addedLater := itemPrices{general: []namedPrice{general("b", 60000)}, ended: []endedPrice{ended("a", 40000, -10)}}
	addedEarlier := itemPrices{general: []namedPrice{general("a", 60000)}, ended: []endedPrice{ended("b", 40000, -10)}}

	for _, c := range []struct {
		name string
		item itemPrices
		at   *time.Time
		want []float64
	}{
		{"today", changed, nil, []float64{100000}},
		{"before the first change", changed, at(-30), []float64{80000}},
		{"between the changes", changed, at(-15), []float64{90000}},
		{"after the last change", changed, at(-5), []float64{100000}},
		{"at the moment of a change: the new price", changed, at(-10), []float64{100000}},
		{"before the outlet had a price", outlet, at(-30), []float64{100000}},
		{"while the outlet had a price", outlet, at(-15), []float64{70000}},
		{"after the outlet's price was removed", outlet, at(-5), []float64{100000}},
		{"the outlet's price today", ownNow, nil, []float64{60000}},
		{"before the outlet's price today", ownNow, at(-30), []float64{100000}},
		{"a size stored twice, today", twice, nil, []float64{70000, 85000}},
		{"a size stored twice, before a change", twice, at(-15), []float64{70000, 80000}},
		{"a removed size before it went", gone, at(-15), []float64{50000}},
		{"a removed size after it went", gone, at(-5), nil},
		{"a removed size today", gone, nil, nil},
		{"a removed size with an outlet price", goneOwn, at(-15), []float64{45000}},
		{"an outlet price without a variant", orphan, nil, nil},
		{"an ended price of Rp0 is none", fromZero, at(-30), nil},
		{"after the price of Rp0", fromZero, at(-15), []float64{50000}},
		{"an outlet price next to a general price of Rp0", zeroThenOutlet, at(-15), []float64{40000}},
		{"an ended outlet price of Rp0", ownZero, at(-15), nil},
		{"today's Rp0 stays", zeroToday, nil, []float64{0}},
		{"a general Rp0 from before the outlet's own price is none", zeroOwnSince, at(-15), nil},
		{"the outlet's price next to a general Rp0", zeroOwnSince, nil, []float64{50000}},
		{"a size added again, the new id after the old", addedLater, at(-15), []float64{40000, 60000}},
		{"a size added again, the new id before the old", addedEarlier, at(-15), []float64{40000, 60000}},
	} {
		if got := c.item.at(c.at); !slices.Equal(got, c.want) {
			t.Errorf("%s: at = %v, want %v", c.name, got, c.want)
		}
	}

	for _, c := range []struct {
		name string
		item itemPrices
		sold float64
		at   *time.Time
		want *time.Time
	}{
		{"an older price", changed, 90000, nil, at(-10)},
		{"an even older price", changed, 80000, nil, at(-20)},
		{"under a rupiah off", changed, 89999.6, nil, at(-10)},
		{"never a price", changed, 85000, nil, nil},
		{"ended before the sale", changed, 80000, at(-15), at(-20)},
		{"ended after the sale", changed, 90000, at(-30), nil},
		{"the outlet's older price", outlet, 70000, at(-5), at(-10)},
		{"the general price from before the outlet's", ownNow, 100000, nil, at(-20)},
		{"a removed size", gone, 50000, nil, at(-10)},
		{"Rp0 was never a price", fromZero, 0, nil, nil},
		{"a general Rp0 that ended for the outlet was never a price", zeroOwnSince, 0, nil, nil},
	} {
		if got := c.item.validUntil(c.sold, c.at); (got == nil) != (c.want == nil) || got != nil && !got.Equal(*c.want) {
			t.Errorf("%s: valid until %v, want %v", c.name, got, c.want)
		}
	}

	// The database's clock stamps the history. Without a proven time every row has ended, also one that
	// lies a second ahead of the server's clock.
	ahead := time.Now().Add(time.Second)
	skewed := itemPrices{general: []namedPrice{general("a", 100000)}, ended: []endedPrice{{variantID: "a", price: price(90000), until: ahead}}}
	if got := skewed.at(nil); !slices.Equal(got, []float64{100000}) {
		t.Errorf("without a time: at = %v, want today's price only", got)
	}
	if got := skewed.validUntil(90000, nil); got == nil || !got.Equal(ahead) {
		t.Errorf("without a time: valid until %v, want %v", got, ahead)
	}
}
