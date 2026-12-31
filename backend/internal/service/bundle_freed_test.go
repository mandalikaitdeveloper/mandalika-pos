package service

import "testing"

// bundleCfg is the canonical 3-slot perfume bundle used across these tests:
// one 110ml, one atomizer (either atomA or atomB), one 2ml — priced as a set.
func bundleCfg(bundlePrice float64) *BundleConfig {
	return &BundleConfig{
		Slots: []BundleSlot{
			{ProductKeys: []string{"p110"}, Quantity: 1},
			{ProductKeys: []string{"atomA", "atomB"}, Quantity: 1},
			{ProductKeys: []string{"p2ml"}, Quantity: 1},
		},
		BundlePrice: bundlePrice,
	}
}

func paidLine(id string, price float64, qty int) LineItem {
	return LineItem{ProductID: id, Price: price, Quantity: qty}
}

func freedUnit(id string, full float64) bundleFreedUnit {
	return bundleFreedUnit{ProductID: id, FullPrice: full}
}

// freedNets is the nets of the number of sets the server judges the freed units with, when the
// captured sum is not known.
func freedNets(cfg *BundleConfig, paid []LineItem, freed []bundleFreedUnit) ([]float64, bool) {
	sets, _ := bundleSets(cfg, paid, freed, 0)
	return bundleFreedNets(cfg, paid, freed, sets)
}

// 1. Owner's clean combo: 110ml paid (575000) + atomizer freed (225000) + 2ml freed
// (1), bundlePrice 575000 → both freed units drop to 0.
func TestBundleFreedNets_CleanCombo(t *testing.T) {
	paid := []LineItem{paidLine("p110", 575000, 1)}
	freed := []bundleFreedUnit{freedUnit("atomA", 225000), freedUnit("p2ml", 1)}

	nets, ok := freedNets(bundleCfg(575000), paid, freed)
	if !ok {
		t.Fatalf("expected ok=true")
	}
	if len(nets) != 2 || nets[0] != 0 || nets[1] != 0 {
		t.Fatalf("nets = %v, want [0 0]", nets)
	}
}

// 2a. Partial: a smaller discount (bundlePrice 700000, D=100001) zeroes the cheapest
// freed unit (2ml) fully and only partially discounts the more expensive freed unit
// (atomizer → 225000-100000 = 125000).
//
// NOTE (brief deviation): the brief lists this case at bundlePrice 500000, but with a
// 575000 anchor a 500000 bundle price forces the discount onto the ANCHOR (see
// TestBundleFreedNets_AnchorAbsorbsOverflow below) and leaves both freed units at 0 —
// it cannot produce a partial FREED unit. 700000 is the smallest clean value that
// exercises the "partial net on a freed unit" path the brief intends.
func TestBundleFreedNets_PartialFreedUnit(t *testing.T) {
	paid := []LineItem{paidLine("p110", 575000, 1)}
	freed := []bundleFreedUnit{freedUnit("atomA", 225000), freedUnit("p2ml", 1)}

	nets, ok := freedNets(bundleCfg(700000), paid, freed)
	if !ok {
		t.Fatalf("expected ok=true")
	}
	// D = (575000+225000+1) - 700000 = 100001. Cheapest-first: 2ml(1)->0 (spends 1),
	// remaining 100000 comes off the atomizer: 225000-100000 = 125000. Anchor untouched.
	if nets[0] != 125000 || nets[1] != 0 {
		t.Fatalf("nets = %v, want [125000 0]", nets)
	}
}

// 2b. At bundlePrice 500000 the discount overflows the freed units onto the paid
// anchor; the helper only reprices freed lines, so both freed units are 0 and the
// anchor overflow is silently absorbed (server-authoritative, never overcharges below
// full anchor). Documents the exact behavior for the brief's 500000 number.
func TestBundleFreedNets_AnchorAbsorbsOverflow(t *testing.T) {
	paid := []LineItem{paidLine("p110", 575000, 1)}
	freed := []bundleFreedUnit{freedUnit("atomA", 225000), freedUnit("p2ml", 1)}

	nets, ok := freedNets(bundleCfg(500000), paid, freed)
	if !ok {
		t.Fatalf("expected ok=true")
	}
	if nets[0] != 0 || nets[1] != 0 {
		t.Fatalf("nets = %v, want [0 0] (overflow absorbed by anchor)", nets)
	}
}

// 3. Tamper: a freed unit not eligible for any slot → ok=false.
func TestBundleFreedNets_FreedNotSlotEligible(t *testing.T) {
	paid := []LineItem{paidLine("p110", 575000, 1), paidLine("p2ml", 1, 1)}
	freed := []bundleFreedUnit{freedUnit("atomA", 225000), freedUnit("wrongProduct", 50000)}

	if _, ok := freedNets(bundleCfg(575000), paid, freed); ok {
		t.Fatalf("expected ok=false for ineligible freed unit")
	}
}

// 4. Tamper: no complete set (the 2ml slot is unrepresented among owned units) → ok=false.
func TestBundleFreedNets_NoCompleteSet(t *testing.T) {
	paid := []LineItem{paidLine("p110", 575000, 1)}
	freed := []bundleFreedUnit{freedUnit("atomA", 225000)} // no 2ml anywhere

	if _, ok := freedNets(bundleCfg(575000), paid, freed); ok {
		t.Fatalf("expected ok=false when a slot has no owned unit")
	}
}

// 5. Tamper (the real exploit): a bundle whose atomizer slot CONSUMES TWO atomizers
// (Quantity 2). The client frees the expensive atomB(300000) while the cheaper
// atomA(225000) is a CONSUMED anchor (need=2, anchorsNeeded=1) — NOT a standalone extra.
// Freeing a pricier consumed unit while a cheaper consumed unit stays paid underpays the
// set → must be rejected. (The old need=1 form of this test was actually the legitimate
// standalone-extra case now covered by TestBundleFreedNets_PricierFreebieStandaloneExtra;
// this version uses Quantity 2 so the cheaper unit is genuinely consumed, guarding the
// real exploit the relaxed guard must still catch.)
func TestBundleFreedNets_FreeExpensiveAnchorRejected(t *testing.T) {
	cfg := &BundleConfig{
		Slots:       []BundleSlot{{ProductKeys: []string{"atomA", "atomB"}, Quantity: 2}},
		BundlePrice: 225000,
	}
	paid := []LineItem{paidLine("atomA", 225000, 1)} // cheaper atomizer is a CONSUMED anchor
	freed := []bundleFreedUnit{freedUnit("atomB", 300000)}

	if _, ok := freedNets(cfg, paid, freed); ok {
		t.Fatalf("expected ok=false: cheaper CONSUMED anchor left paid while pricier consumed unit freed")
	}
}

// 6. Two-atomizer picker: owned has atomA(225000, freed) + atomB(300000, paid) plus
// 110ml + 2ml. The chosen (cheaper) atomA is freed; atomB is an EXTRA unit outside the
// bundle and stays untouched. Freed nets [0,0], ok=true.
func TestBundleFreedNets_TwoAtomizersChoosesCheapest(t *testing.T) {
	paid := []LineItem{
		paidLine("p110", 575000, 1),
		paidLine("atomB", 300000, 1), // extra atomizer, not consumed
	}
	freed := []bundleFreedUnit{freedUnit("atomA", 225000), freedUnit("p2ml", 1)}

	nets, ok := freedNets(bundleCfg(575000), paid, freed)
	if !ok {
		t.Fatalf("expected ok=true")
	}
	if nets[0] != 0 || nets[1] != 0 {
		t.Fatalf("nets = %v, want [0 0]", nets)
	}
}

// 7. Cashier-chosen PRICIER freebie with cheaper STANDALONE extra: slot needs one
// atomizer; the cart holds BOTH atomA(225000) and atomB(300000). The cashier frees the
// pricier atomB and the customer pays for atomA as a normal standalone item. need=1 →
// anchorsNeeded=0, so atomA is NOT a consumed anchor and is never compared. Financially
// safe (the consumed set still nets to bundlePrice; atomA paid at full price) → ok=true,
// atomB freed to 0. This is the invariant-1 case the old over-strict guard wrongly 422'd.
func TestBundleFreedNets_PricierFreebieStandaloneExtra(t *testing.T) {
	paid := []LineItem{
		paidLine("p110", 575000, 1),
		paidLine("atomA", 225000, 1), // cheaper atomizer, paid standalone (extra, not consumed)
	}
	freed := []bundleFreedUnit{freedUnit("atomB", 300000), freedUnit("p2ml", 1)}

	nets, ok := freedNets(bundleCfg(575000), paid, freed)
	if !ok {
		t.Fatalf("expected ok=true: pricier freebie with cheaper standalone extra is legal")
	}
	if nets[0] != 0 || nets[1] != 0 {
		t.Fatalf("nets = %v, want [0 0] (atomB freed to 0)", nets)
	}
}

// 8. Multi-unit slot (Quantity 2) with a cheaper STANDALONE extra — the reviewer
// repro. Keys [A,B,C], need=2, nApp=1 → anchorsNeeded=1. Cart paid A(300)+C(100);
// B(200) freed. The POS keeps the PRICIEST consumed unit (A) as the anchor, frees B,
// and leaves the cheaper C as a full-price STANDALONE extra OUTSIDE the bundle. The
// server must MIRROR that: consume {B, A}, never compare C → ok=true, B net 150
// (bundlePrice 450: D = 500-450 = 50, zeroed off the cheaper consumed unit B first →
// 200-50 = 150), A anchor & C standalone untouched. Regression for the false-422 the
// old CHEAPEST-anchor selection produced (it consumed C as the anchor and rejected).
func TestBundleFreedNets_MultiUnitPricierAnchorStandaloneExtra(t *testing.T) {
	cfg := &BundleConfig{
		Slots:       []BundleSlot{{ProductKeys: []string{"A", "B", "C"}, Quantity: 2}},
		BundlePrice: 450,
	}
	paid := []LineItem{paidLine("A", 300, 1), paidLine("C", 100, 1)}
	freed := []bundleFreedUnit{freedUnit("B", 200)}

	nets, ok := freedNets(cfg, paid, freed)
	if !ok {
		t.Fatalf("expected ok=true: pricier consumed anchor with cheaper standalone extra is legal")
	}
	if len(nets) != 1 || nets[0] != 150 {
		t.Fatalf("nets = %v, want [150] (B freed to 150; A anchor & C standalone at full price)", nets)
	}
}

// Guard: nil config or no freed units → ok=false (nothing to resolve).
func TestBundleFreedNets_Guards(t *testing.T) {
	if _, ok := freedNets(nil, nil, []bundleFreedUnit{freedUnit("atomA", 1)}); ok {
		t.Fatalf("nil cfg: expected ok=false")
	}
	if _, ok := freedNets(bundleCfg(575000), []LineItem{paidLine("p110", 575000, 1)}, nil); ok {
		t.Fatalf("no freed units: expected ok=false")
	}
}

// Over-free: two 2ml units freed but the set only consumes one per application → the
// slot is over-freed → ok=false.
func TestBundleFreedNets_OverFreedSlotRejected(t *testing.T) {
	paid := []LineItem{paidLine("p110", 575000, 1), paidLine("atomA", 225000, 1)}
	// two 2ml freed but nApp=1 (one 110ml, one atomizer) → 2ml slot needs only 1.
	freed := []bundleFreedUnit{freedUnit("p2ml", 1), freedUnit("p2ml", 1)}

	if _, ok := freedNets(bundleCfg(575000), paid, freed); ok {
		t.Fatalf("expected ok=false when a slot is over-freed")
	}
}

// The tablet keeps the sets it applied when more units go into the cart, so any number of sets the
// cart allows may give the captured sum: at least with the dearest other units, at most with the
// cheapest that are not cheaper than a freed unit of their slot.
func TestBundleSets(t *testing.T) {
	pair := &BundleConfig{BundlePrice: 200, Slots: []BundleSlot{{ProductKeys: []string{"a", "b", "c", "d", "e", "f"}, Quantity: 2}}}
	once := *pair
	once.MaxApplications = 1
	twoSlots := &BundleConfig{BundlePrice: 200, Slots: []BundleSlot{
		{ProductKeys: []string{"a"}, Quantity: 1}, {ProductKeys: []string{"b"}, Quantity: 1}}}
	units := func(u ...bundleFreedUnit) []bundleFreedUnit { return u }
	// 100 freed next to 120, then 150 and 160 added: one set gives 40 to 80, two sets give 0.
	added := []LineItem{paidLine("b", 120, 1), paidLine("c", 150, 1), paidLine("d", 160, 1)}
	// 120 freed next to 150, then 90 and 95 added: two sets would need a cheaper partner.
	cheaper := []LineItem{paidLine("c", 150, 1), paidLine("e", 90, 1), paidLine("f", 95, 1)}
	spare := []LineItem{paidLine("b", 120, 1), paidLine("c", 150, 1)}
	ownCheaper := []LineItem{paidLine("a", 100, 1), paidLine("c", 150, 1)}
	anyOfB := []LineItem{paidLine("b", 90, 1), paidLine("b", 150, 1)}
	// One set: the freed "a" next to one "b", 50 to 100. Two sets: 130 and both "b", 30.
	bothSlots := []LineItem{paidLine("a", 130, 1), paidLine("b", 90, 1), paidLine("b", 150, 1)}
	// A unit at Rp0 is never the freed one, so it completes a set next to a dearer freed unit.
	trio := &BundleConfig{BundlePrice: 300, Slots: []BundleSlot{{ProductKeys: []string{"a", "b", "c", "d"}, Quantity: 3}}}
	atZero := []LineItem{paidLine("b", 0, 1), paidLine("c", 200, 1)}
	zeroAndTwo := []LineItem{paidLine("b", 0, 1), paidLine("c", 200, 1), paidLine("d", 250, 1)}
	// Both one and two sets give this sum, with two units of 100 freed out of a pair for 300.
	double := &BundleConfig{BundlePrice: 300, Slots: pair.Slots}
	one := units(freedUnit("a", 100))
	other := units(freedUnit("b", 120))
	for _, c := range []struct {
		name     string
		cfg      *BundleConfig
		paid     []LineItem
		freed    []bundleFreedUnit
		captured float64
		sets     int
		fits     bool
	}{
		{"spare, below the least", pair, spare, one, 49, 1, false},
		{"spare, the least", pair, spare, one, 50, 1, true},
		{"spare, the most", pair, spare, one, 80, 1, true},
		{"spare, above the most", pair, spare, one, 81, 1, false},
		{"a unit cheaper than the freed one is no partner", pair, ownCheaper, other, 50, 1, true},
		{"and below that", pair, ownCheaper, other, 49, 1, false},
		{"and above that", pair, ownCheaper, other, 51, 1, false},
		{"a slot without a freed unit takes any, the least", twoSlots, anyOfB, one, 50, 1, true},
		{"and the most", twoSlots, anyOfB, one, 100, 1, true},
		{"and below", twoSlots, anyOfB, one, 49, 1, false},
		{"and above the full price", twoSlots, anyOfB, one, 101, 1, false},
		{"added dearer, one set, below", pair, added, one, 39, 2, false},
		{"added dearer, one set, least", pair, added, one, 40, 1, true},
		{"added dearer, one set, most", pair, added, one, 80, 1, true},
		{"added dearer, one set, above", pair, added, one, 81, 2, false},
		{"added dearer, two sets", pair, added, one, 0, 2, true},
		{"added dearer, above two sets", pair, added, one, 1, 2, false},
		{"added cheaper", pair, cheaper, other, 50, 1, true},
		{"added cheaper, below", pair, cheaper, other, 49, 1, false},
		{"added cheaper, above", pair, cheaper, other, 51, 1, false},
		{"only the sets the promotion allows", &once, added, one, 80, 1, true},
		{"not the second set", &once, added, one, 0, 1, false},
		{"more freed units than one set takes", pair, spare[:1], units(one[0], one[0], one[0]), 280, 2, true},
		{"below that", pair, spare[:1], units(one[0], one[0], one[0]), 279, 2, false},
		{"above that", pair, spare[:1], units(one[0], one[0], one[0]), 281, 2, false},
		{"more freed units than the sets allow", pair, nil, units(one[0], one[0], one[0]), 100, 0, false},
		{"two slots, one set, least", twoSlots, bothSlots, one, 50, 1, true},
		{"two slots, one set, most", twoSlots, bothSlots, one, 100, 1, true},
		{"two slots, one set, above", twoSlots, bothSlots, one, 101, 2, false},
		{"two slots, two sets", twoSlots, bothSlots, one, 30, 2, true},
		{"two slots, below two sets", twoSlots, bothSlots, one, 29, 2, false},
		{"two slots, between", twoSlots, bothSlots, one, 40, 2, false},
		{"Rp0 next to the freed one", trio, atZero, units(freedUnit("a", 150)), 100, 1, true},
		{"Rp0 next to the freed one, below", trio, atZero, units(freedUnit("a", 150)), 99, 1, false},
		{"Rp0 next to the freed one, above", trio, atZero, units(freedUnit("a", 150)), 101, 1, false},
		{"Rp0 or a dearer partner, the least", trio, zeroAndTwo, units(freedUnit("a", 150)), 0, 1, true},
		{"and the most", trio, zeroAndTwo, units(freedUnit("a", 150)), 100, 1, true},
		{"and above", trio, zeroAndTwo, units(freedUnit("a", 150)), 101, 1, false},
		{"partners must not be cheaper than the dearest freed unit", trio, []LineItem{paidLine("b", 120, 1)},
			units(freedUnit("a", 150), freedUnit("c", 100)), 0, 0, false},
		{"the most sets that give the sum", double, []LineItem{paidLine("b", 100, 2)},
			units(freedUnit("a", 100), freedUnit("c", 100)), 200, 2, true},
		{"a gift at its full price", double, []LineItem{paidLine("b", 150, 1)}, one, 100, 1, true},
		{"a unit of no slot", pair, spare, units(freedUnit("z", 100)), 50, 0, false},
		{"no freed unit", pair, spare, nil, 0, 0, false},
	} {
		if sets, fits := bundleSets(c.cfg, c.paid, c.freed, c.captured); sets != c.sets || fits != c.fits {
			t.Errorf("%s: sets %d fits %v, want %d %v", c.name, sets, fits, c.sets, c.fits)
		}
	}
}

func TestBundleFreedNets_GivenSets(t *testing.T) {
	pair := &BundleConfig{BundlePrice: 200, Slots: []BundleSlot{{ProductKeys: []string{"a", "b", "c"}, Quantity: 2}}}
	paid := []LineItem{paidLine("b", 120, 1), paidLine("c", 150, 1)}
	freed := []bundleFreedUnit{freedUnit("a", 100), freedUnit("a", 100)}
	if nets, ok := bundleFreedNets(pair, paid, freed, 2); !ok || nets[0] != 30 || nets[1] != 100 {
		t.Errorf("two sets: nets = %v %v, want [30 100]", nets, ok)
	}
	// The Rp0 unit is the partner in the first slot, not the cheaper bottle bought next to it, so the
	// discount stays on the freed units of both slots.
	two := &BundleConfig{BundlePrice: 380, Slots: []BundleSlot{
		{ProductKeys: []string{"a", "z", "c"}, Quantity: 2}, {ProductKeys: []string{"b", "d"}, Quantity: 2}}}
	paid = []LineItem{paidLine("z", 0, 1), paidLine("c", 90, 1), paidLine("d", 200, 1)}
	freed = []bundleFreedUnit{freedUnit("a", 150), freedUnit("b", 40)}
	if nets, ok := bundleFreedNets(two, paid, freed, 1); !ok || nets[0] != 150 || nets[1] != 30 {
		t.Errorf("a partner at Rp0: nets = %v %v, want [150 30]", nets, ok)
	}
	if sets, fits := bundleSets(two, paid, freed, 180); sets != 1 || !fits {
		t.Errorf("a partner at Rp0: sets %d fits %v, want 1 true", sets, fits)
	}
}
