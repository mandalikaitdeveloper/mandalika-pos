package service

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// The marks of a sale (orders.price_warning_reason and gift_warning_reason, comma-joined). A mark
// never refuses a sale and never changes its lines or total.
const (
	PriceMarkListDiffers = "list_price_differs"   // a line sold at a price other than the price list
	PriceMarkOlder       = "older_list_price"     // a line sold at an earlier price of the list, ended before the sale
	PriceMarkNotInList   = "not_in_price_list"    // a line whose product or size is not in the price list
	PriceMarkBundle      = "bundle_price_differs" // a bundle sold at another price than the set one
	PriceMarkReplaced    = "replaces_marked_sale" // the sale replaces a marked one; on the sale only, not a line

	GiftMarkPromoInactive = "gift_promo_inactive"   // promotion switched off or removed
	GiftMarkPromoMismatch = "gift_promo_mismatch"   // date, hours, outlet, code, item or number does not fit
	GiftMarkPriceDiffers  = "gift_price_differs"    // entitled, but at another price
	GiftMarkNoReason      = "gift_no_reason"        // names neither a promotion nor a loyalty condition
	GiftMarkLoyalty       = "gift_loyalty_unproven" // the loyalty condition does not give this item
	GiftMarkCustomerGone  = "gift_customer_gone"    // the customer of the loyalty condition is gone
	GiftMarkYearlyTaken   = "gift_yearly_taken"     // the yearly gift of this trigger was already taken this year
)

// The marks about the points a sale used (orders.discount_warning_reason).
const (
	PointsMarkUnconfirmed = "points_unconfirmed" // a tablet sale used points the server had not confirmed for it
	PointsMarkDebt        = "points_debt"        // the balance did not cover the points; the rest is points debt
)

// markListPrices compares each normal line with the price list (the outlet price, else the product
// price) in whole rupiah: today's price and, where the time of the sale is proven (PriceTime), the
// price of then. A line sold at neither gets listPrice (that of then) and its mark; an earlier price
// that had ended before the sale is marked as an older one, with the time it ended. A line whose
// item is not in the list today and had no price at a proven time is marked as not in the list, also
// when it is taken over from a replaced sale. The returned reason is for the order, with the mark the
// bundle step gave pieces sold at another bundle price. It runs after the bundle step and after the
// gifts are judged: gift lines and priced bundle pieces are not compared; the pieces of a group kept
// unpriced are, and so is a line whose bundle fields were removed. A marked gift without a
// giftListPrice gets it here. A Backoffice correction compares no price: the marks of the replaced
// sale are copied with its lines, and its price reason is returned unchanged.
//
// A line a tablet sends in a void replacement, with the product, size and
// whole-rupiah price of a normal line of the replaced sale, takes over that line's list price and
// older price time. A line without a list price is taken over only if the replaced sale's lines were
// compared, which is not so for a sale with a gift mark, a broken bundle or a line that was not in
// the price list. This covers only as many units as the replaced sale had at that price; a line
// that is covered only in part is compared.
func markListPrices(ctx context.Context, tx pgx.Tx, in *CreateOrderInput) (string, error) {
	var idx []int
	var refs []variantRef
	var prices []float64
	var valueOnly []bool // a marked gift: only its list price is read
	for i, it := range in.Items {
		value := it.giftListPrice == nil && hasGiftMark(it.mark)
		compare := !in.copiedLines && !it.IsReward && (it.BundleGroup == 0 || it.bundle != nil && it.bundle.kept)
		if !value && !compare {
			continue
		}
		// A malformed id is left out, so that this read cannot abort the sale's transaction.
		pid, err := uuid.Parse(it.ProductID)
		if err != nil {
			continue
		}
		idx, valueOnly = append(idx, i), append(valueOnly, !compare)
		refs, prices = append(refs, variantRef{pid.String(), it.VariantSize}), append(prices, it.Price)
	}
	found := map[string]bool{}
	for _, it := range in.Items {
		if it.mark == PriceMarkBundle {
			found[PriceMarkBundle] = true
		}
	}
	if len(idx) == 0 {
		return priceReason(in, found), nil
	}
	listed, err := readListedLines(ctx, tx, in, refs, prices)
	if err != nil {
		return "", err
	}

	// Which lines take over from the replaced sale, and which need the earlier prices. An honest sale
	// needs none.
	used := map[int]int{} // units of the replaced sale already taken over, per product, size and price
	taken := make([]bool, len(listed))
	var earlier []variantRef
	for n, l := range listed {
		qty := in.Items[idx[n]].Quantity
		if !valueOnly[n] && l.key != nil && used[*l.key]+qty <= *l.units {
			used[*l.key] += qty
			taken[n] = true
		}
		// A line taken over needs them only when its item is gone from the list.
		needsThen := !l.same && (!taken[n] || !l.known && in.PriceTime != nil)
		if valueOnly[n] && in.PriceTime != nil || !valueOnly[n] && needsThen {
			earlier = append(earlier, refs[n])
		}
	}
	history, err := loadItemPrices(ctx, tx, in.OutletID, earlier)
	if err != nil {
		return "", err
	}

	for n, l := range listed {
		line := &in.Items[idx[n]]
		item := history[refs[n]] // empty when not loaded
		list, then := l.list, []float64(nil)
		if in.PriceTime != nil {
			if then = item.at(in.PriceTime); len(then) > 0 {
				list = &then[0]
			}
		}
		var marks []string
		switch {
		case valueOnly[n]:
			line.giftListPrice = list // nil when the item is not in the price list
			continue
		case taken[n]:
			if l.takenList != nil {
				line.listPrice, line.oldPriceUntil = l.takenList, l.takenUntil
				if l.takenUntil != nil {
					marks = append(marks, PriceMarkOlder)
				} else {
					marks = append(marks, PriceMarkListDiffers)
				}
			}
			if !l.known && len(then) == 0 {
				marks = append(marks, PriceMarkNotInList) // in a replacement too
			}
		case l.same || holdsPrice(then, line.Price):
			continue
		case !l.known && len(then) == 0:
			marks = append(marks, PriceMarkNotInList)
		default:
			line.listPrice = list
			if line.oldPriceUntil = item.validUntil(line.Price, in.PriceTime); line.oldPriceUntil != nil {
				marks = append(marks, PriceMarkOlder)
			} else {
				marks = append(marks, PriceMarkListDiffers)
			}
		}
		for _, mark := range marks {
			found[mark] = true
		}
		line.mark = strings.Join(marks, ",")
	}
	return priceReason(in, found), nil
}

// priceReason is the price reason of a sale: each price mark found on its lines, in a fixed order. A
// Backoffice correction keeps the replaced sale's reason.
func priceReason(in *CreateOrderInput, found map[string]bool) string {
	if in.copiedLines {
		return in.replacedPriceReason
	}
	var reasons []string
	for _, mark := range []string{PriceMarkListDiffers, PriceMarkOlder, PriceMarkBundle, PriceMarkNotInList} {
		if found[mark] {
			reasons = append(reasons, mark)
		}
	}
	return strings.Join(reasons, ",")
}

// saleMarked reports whether a stored sale has a price or gift mark.
func saleMarked(ctx context.Context, tx pgx.Tx, orderID string) (bool, error) {
	var marked bool
	if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM orders WHERE id=$1
		AND (price_warning_reason IS NOT NULL OR gift_warning_reason IS NOT NULL))`, orderID).Scan(&marked); err != nil {
		return false, fmt.Errorf("read the mark of the replaced sale: %w", err)
	}
	return marked, nil
}

// listedLine is a line next to today's price list and the replaced sale.
type listedLine struct {
	known, same bool     // the item is in the list; at the sold price
	list        *float64 // the first list price; nil when not known
	key, units  *int     // the replaced sale's units at this product, size and price
	takenList   *float64
	takenUntil  *time.Time
}

// readListedLines reads one listedLine per ref, in the order of the refs.
func readListedLines(ctx context.Context, tx pgx.Tx, in *CreateOrderInput, refs []variantRef, prices []float64) ([]listedLine, error) {
	var pids, sizes []string
	for _, ref := range refs {
		pids, sizes = append(pids, ref.productID), append(sizes, ref.size)
	}
	// A size may be stored twice for a product: any of its prices counts as the list price.
	// $5 is the replaced sale, NULL for any other sale.
	rows, err := tx.Query(ctx, `
		WITH replaced AS (
		  SELECT row_number() OVER () AS k, i.product_id, i.variant_size, round(i.price) AS price,
		         sum(i.quantity) AS units, max(i.list_price) AS list_price, max(i.old_price_until) AS old_price_until
		    FROM order_items i JOIN orders o ON o.id = i.order_id
		   WHERE i.order_id = $5 AND i.bundle_group IS NULL AND i.reward_promotion_id IS NULL AND i.price > 0
		     AND i.sold_as_gift IS NOT TRUE
		     AND (i.list_price IS NOT NULL OR o.gift_warning_reason IS NULL
		          AND strpos(COALESCE(o.discount_warning_reason, ''), 'bundle_invalid') = 0
		          AND strpos(COALESCE(o.price_warning_reason, ''), 'not_in_price_list') = 0)
		   GROUP BY i.product_id, i.variant_size, round(i.price))
		SELECT count(v.id) > 0,
		       max(r.k)::int, max(r.units)::int, max(r.list_price)::float8, max(r.old_price_until),
		       COALESCE(bool_or(round(COALESCE(op.price, v.price)) = round(u.price::numeric)), false),
		       (array_agg(COALESCE(op.price, v.price) ORDER BY v.id))[1]::float8
		  FROM unnest($2::uuid[], $3::text[], $4::float8[]) WITH ORDINALITY AS u(pid, size, price, n)
		  LEFT JOIN replaced r
		    ON r.product_id = u.pid AND r.variant_size = u.size AND r.price = round(u.price::numeric(14,2))
		  LEFT JOIN product_variants v ON v.product_id = u.pid AND v.size = u.size
		  LEFT JOIN outlet_variant_price op
		    ON op.outlet_id = $1 AND op.product_id = v.product_id AND op.variant_size = v.size
		 GROUP BY u.n
		 ORDER BY u.n`,
		in.OutletID, pids, sizes, prices, nullUUID(in.ReplacesOrderID))
	if err != nil {
		return nil, fmt.Errorf("compare list prices: %w", err)
	}
	var out []listedLine
	var l listedLine
	if _, err := pgx.ForEachRow(rows, []any{&l.known, &l.key, &l.units, &l.takenList, &l.takenUntil, &l.same, &l.list}, func() error {
		out = append(out, l)
		return nil
	}); err != nil {
		return nil, fmt.Errorf("compare list prices: %w", err)
	}
	return out, nil
}

// judgeGifts gives the gift reason of a sale: one token per kind, in line order. A line that names a
// promotion is judged by its resolver. A line that names a loyalty condition is proven by a matched
// product_reward condition of this sale, for one unit of an item on its menu, once per condition; a
// proven one not sold at Rp0 is marked for its price. alreadyTaken names the matched conditions whose
// yearly gift the customer had before. earned holds, by line index, the proven conditions, for the audit rows.
func judgeGifts(items []OrderItem, applied []AppliedCondition, customerGone bool, alreadyTaken map[string]bool) (string, map[int]AppliedCondition) {
	menu := map[string]AppliedCondition{} // conditionID -> matched product_reward
	for _, a := range applied {
		if a.RewardType == "product_reward" {
			menu[a.ConditionID] = a
		}
	}
	earned := map[int]AppliedCondition{}
	used := map[string]bool{}
	var reasons []string
	for i, it := range items {
		if !it.IsReward {
			continue
		}
		a, ok := menu[it.RewardConditionID]
		proven := ok && it.Quantity == 1 && !used[a.ConditionID] && rewardLineAllowed(a.RewardProductIDs, it.ProductID, it.VariantSize)
		if proven {
			used[a.ConditionID] = true
			earned[i] = a
		}
		mark := ""
		switch {
		case it.RewardPromotionID != "":
			mark = it.giftMark
			if mark == "" && !it.giftProven {
				mark = GiftMarkPromoMismatch // no resolver confirmed the line
			}
		case proven:
			if math.Round(it.Subtotal) != 0 {
				mark = GiftMarkPriceDiffers
			}
		case it.RewardConditionID == "":
			mark = GiftMarkNoReason
		case customerGone:
			mark = GiftMarkCustomerGone
		case alreadyTaken[it.RewardConditionID]:
			mark = GiftMarkYearlyTaken
		default:
			mark = GiftMarkLoyalty
		}
		items[i].mark = mark
		if mark != "" && !contains(reasons, mark) {
			reasons = append(reasons, mark)
		}
	}
	return strings.Join(reasons, ","), earned
}

// copiedGiftMarks are the gift marks a Backoffice correction takes over from the replaced sale: all
// of them. The lines are copied, so they are still true, whatever the promotions say today.
var copiedGiftMarks = []string{GiftMarkPromoInactive, GiftMarkPromoMismatch, GiftMarkPriceDiffers,
	GiftMarkNoReason, GiftMarkLoyalty, GiftMarkCustomerGone, GiftMarkYearlyTaken}

// copiedLineMarks are the line marks a Backoffice correction takes over with a line.
var copiedLineMarks = append([]string{PriceMarkListDiffers, PriceMarkOlder, PriceMarkNotInList}, copiedGiftMarks...)

// withCopiedLineMarks adds to each line the marks of the line it copies. It changes items.
func withCopiedLineMarks(items []OrderItem) {
	for i := range items {
		items[i].mark = withCopiedMarks(items[i].mark, items[i].storedMark, copiedLineMarks)
	}
}

// hasGiftMark reports whether a line's mark holds a gift token.
func hasGiftMark(mark string) bool {
	return slices.ContainsFunc(strings.Split(mark, ","), func(m string) bool { return contains(copiedGiftMarks, m) })
}

// forAnotherCustomer rewrites the gift marks of a sale that moves to another customer: a mark that
// speaks about the old customer only says that the gift is not proven.
func forAnotherCustomer(reason string) string {
	marks := strings.Split(reason, ",")
	for i, mark := range marks {
		if mark == GiftMarkCustomerGone || mark == GiftMarkYearlyTaken {
			marks[i] = GiftMarkLoyalty
		}
	}
	return strings.Join(marks, ",")
}

// customerDiscountMarks are the discount reasons about the sale's customer.
var customerDiscountMarks = []string{string(ViolationRequiresCustomer), string(ViolationWrongCustomer), string(ViolationPerCustomerCapReached),
	PointsMarkUnconfirmed}

// copiedDiscountMarks are the discount reasons a Backoffice correction takes over from the replaced
// sale: the lines are copied, so they are still true, whatever the promotions say today.
var copiedDiscountMarks = append([]string{
	string(ViolationNotStarted), string(ViolationExpired), string(ViolationBelowMin), string(ViolationWrongDay),
	string(ViolationOutsideHours), string(ViolationWrongOutlet), string(ViolationUsageLimit), string(ViolationNotFound),
	string(ViolationNotCombinable), string(ViolationCodeOnly), string(ViolationRewardInvalid), string(ViolationBundleInvalid),
	string(ViolationClockSkew), string(ViolationBundlePriceChanged), string(ViolationBundleBasisReplaced),
	string(ViolationBundleZeroPiece), warnPromoNotReproduced,
}, customerDiscountMarks...)

// withCopiedGiftMarks adds the copied gift marks of the replaced sale to a gift reason.
func withCopiedGiftMarks(reason, replaced string) string {
	return withCopiedMarks(reason, replaced, copiedGiftMarks)
}

// withCopiedMarks adds to a reason those comma-joined tokens of the replaced sale's reason that are
// in copied, each once. Anything else there, like the note on points, is left behind.
func withCopiedMarks(reason, replaced string, copied []string) string {
	var out []string
	if reason != "" {
		out = strings.Split(reason, ",")
	}
	for _, mark := range strings.Split(replaced, ",") {
		if contains(copied, mark) && !contains(out, mark) {
			out = append(out, mark)
		}
	}
	return strings.Join(out, ",")
}

var sentGiftGroup = regexp.MustCompile(`^(bxgy|bundle|spin):[0-9a-fA-F-]{36}:1$`)

// withSentGiftGroups returns a copy of the refund groups with the group the tablet sent for each
// promotion gift the server could not confirm: the lines that sent the same key can then only be
// returned together with it. A group the server built that holds one of those lines moves along
// whole, so that it is never split. A spin key also takes every bundle line; any other key takes no
// bundle piece, so no set:<n> group is split.
func withSentGiftGroups(items []OrderItem, groups []string) []string {
	out := append([]string(nil), groups...)
	for i, it := range items {
		key := it.SentRefundGroup
		if !it.IsReward || it.RewardPromotionID == "" || it.giftProven || it.spinPrize || !sentGiftGroup.MatchString(key) {
			continue
		}
		spin := strings.HasPrefix(key, "spin:")
		member := func(j int, other OrderItem) bool {
			if other.BundleGroup > 0 {
				return spin
			}
			return j == i || other.SentRefundGroup == key
		}
		moved := map[string]bool{}
		for j, other := range items {
			if member(j, other) && out[j] != "" {
				moved[out[j]] = true
			}
		}
		for j, other := range items {
			if member(j, other) || moved[out[j]] {
				out[j] = key
			}
		}
	}
	return out
}
