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
// something to pay and a unit left, else the lowest such line of the same price the promotion counts, else none. A unit
// takes at most its own share of what the line had left to pay before its promotion, so the other units of a line never
// pay for it. It counts into free the units whose whole price came off.
func takeCheapestUnits(promos []*PromoSpec, items []LineItem, left []int64, free []int) {
	for _, p := range promos {
		// What the units this promotion has not taken yet have left to pay, and how many they are.
		pool, rest := slices.Clone(left), make([]int64, len(items))
		for i := range rest {
			rest[i] = int64(items[i].Quantity - free[i])
		}
		open := func(i int) bool { return left[i] > 0 && rest[i] > 0 }
		idx := promoEligibleLines(p, items)
		counted := make([]bool, len(items))
		for i := range counted {
			counted[i] = idx == nil
		}
		for _, i := range idx {
			counted[i] = true
		}
		units := p.cheapestUnits(items)
		next := 0 // the search for another line of this price goes on here: a line that is not open stays so
		for k, u := range units {
			if k > 0 && u.price != units[k-1].price {
				next = 0
			}
			line := u.line
			if !open(line) {
				for next < len(items) && !(items[next].Price == u.price && counted[next] && open(next)) {
					next++
				}
				if next == len(items) {
					continue
				}
				line = next
			}
			share := (pool[line] + rest[line] - 1) / rest[line]
			pool[line] -= share
			rest[line]--
			left[line] -= min(roundRupiah(u.off), share)
			if u.off >= u.price {
				free[line]++
			}
		}
	}
}
