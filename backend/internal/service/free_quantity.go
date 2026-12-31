package service

import "slices"

// freeQuantities is, per line, how many units the customer got for free: a gift line at Rp0, a unit whose whole price
// a cheapest-unit promotion took off, and every unit of a line that promotions and codes together bring to Rp0. A
// manual discount, points and rounding free nothing. It only counts: it never changes or refuses the sale.
//
// The other promotions come off first and each cheapest unit then off one line, so the stack order of the two does
// not matter. Two promotions of the other kind can still give a count that depends on their order.
func freeQuantities(items []OrderItem, pin PricingInput) []int {
	lines := make([]AllocLine, len(items))
	var subtotal float64
	for i := range items {
		lines[i] = AllocLine{LineNo: i, Base: roundRupiah(pin.Items[i].Subtotal)}
		subtotal += pin.Items[i].Subtotal
	}
	// A new input: the sale's own promotions and discounts stay as they are.
	others := pin
	others.ManualDiscount, others.Promos = 0, nil
	var cheapest []*PromoSpec
	var promoSum int64
	for k := range pin.Promos {
		p := &pin.Promos[k]
		promoSum += roundRupiah(calcPromotionDiscount(p, pin.Items, subtotal))
		if p.IsBOGO || p.Kind == DiscountBuyXGetY {
			cheapest = append(cheapest, p)
		} else {
			others.Promos = append(others.Promos, *p)
		}
	}
	left, ok := discountedBases(lines, DiscountComponents(others))
	free := make([]int, len(items))
	if ok {
		takeCheapestUnits(cheapest, pin.Items, left, free)
	}
	// Promotions and codes that reach the subtotal together leave nothing to pay on any line.
	allFree := subtotal > 0 && promoSum >= roundRupiah(subtotal)
	for i, it := range items {
		gift := pin.Items[i].IsReward && lines[i].Base == 0
		if gift || (ok && lines[i].Base > 0 && (allFree || left[i] == 0)) {
			free[i] = it.Quantity
		}
		if it.keptFree != nil {
			free[i] = *it.keptFree
		}
		free[i] = min(max(free[i], 0), it.Quantity)
	}
	return free
}

// takeCheapestUnits takes each unit of the cheapest-unit promotions off one line: the line of the unit while it has
// something to pay and a unit left, else the lowest such line of the same price the promotion counts, else none. It
// counts into free the units whose whole price came off.
func takeCheapestUnits(promos []*PromoSpec, items []LineItem, left []int64, free []int) {
	for _, p := range promos {
		idx := promoEligibleLines(p, items)
		for _, u := range p.cheapestUnits(items) {
			open := func(i int) bool { return left[i] > 0 && free[i] < items[i].Quantity }
			line := u.line
			if !open(line) {
				line = -1
				for i := range items {
					if items[i].Price == u.price && (idx == nil || slices.Contains(idx, i)) && open(i) {
						line = i
						break
					}
				}
			}
			if line < 0 {
				continue
			}
			left[line] -= min(roundRupiah(u.off), left[line])
			if u.price > 0 && u.off >= u.price {
				free[line]++
			}
		}
	}
}
