package service

import (
	"context"
	"fmt"
	"math"
	"regexp"
	"slices"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// The marks of a sale (orders.price_warning_reason and gift_warning_reason, comma-joined). A mark
// never refuses a sale and never changes its lines or total.
const (
	PriceMarkListDiffers = "list_price_differs" // a line sold at a price other than the price list
	PriceMarkNotInList   = "not_in_price_list"  // a line whose product or size is not in the price list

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
// price) in whole rupiah. A differing line gets listPrice and its mark; the returned reason is for
// the order. It runs after the bundle step and after the gifts are judged: gift lines and bundle
// pieces are not compared, a line whose bundle fields were removed is. A marked gift without a
// giftListPrice gets it here. A Backoffice correction compares no price: the marks of the replaced
// sale are copied with its lines, and its price reason is returned unchanged.
//
// A line a tablet sends in a void replacement, with the product, size and
// whole-rupiah price of a normal line of the replaced sale, takes over that line's list price. A
// line without one is taken over only if the replaced sale's lines were compared, which is not so
// for a sale with a gift mark, a broken bundle or a line that was not in the price list. This covers only as many units as the replaced
// sale had at that price; a line that is covered only in part is compared.
func markListPrices(ctx context.Context, tx pgx.Tx, in *CreateOrderInput) (string, error) {
	var idx []int
	var pids, sizes []string
	var prices []float64
	var valueOnly []bool // a marked gift: only its list price is read
	for i, it := range in.Items {
		value := it.giftListPrice == nil && hasGiftMark(it.mark)
		compare := !in.copiedLines && !it.IsReward && it.BundleGroup == 0
		if !value && !compare {
			continue
		}
		// A malformed id is left out, so that this read cannot abort the sale's transaction.
		pid, err := uuid.Parse(it.ProductID)
		if err != nil {
			continue
		}
		idx, valueOnly = append(idx, i), append(valueOnly, !compare)
		pids, sizes, prices = append(pids, pid.String()), append(sizes, it.VariantSize), append(prices, it.Price)
	}
	if len(idx) == 0 {
		return in.replacedPriceReason, nil
	}
	// A size may be stored twice for a product: any of its prices counts as the list price.
	// $5 is the replaced sale, NULL for any other sale.
	rows, err := tx.Query(ctx, `
		WITH replaced AS (
		  SELECT row_number() OVER () AS k, i.product_id, i.variant_size, round(i.price) AS price,
		         sum(i.quantity) AS units, max(i.list_price) AS list_price
		    FROM order_items i JOIN orders o ON o.id = i.order_id
		   WHERE i.order_id = $5 AND i.bundle_group IS NULL AND i.reward_promotion_id IS NULL AND i.price > 0
		     AND i.sold_as_gift IS NOT TRUE
		     AND (i.list_price IS NOT NULL OR o.gift_warning_reason IS NULL
		          AND strpos(COALESCE(o.discount_warning_reason, ''), 'bundle_invalid') = 0
		          AND strpos(COALESCE(o.price_warning_reason, ''), 'not_in_price_list') = 0)
		   GROUP BY i.product_id, i.variant_size, round(i.price))
		SELECT u.n::int, count(v.id) > 0,
		       max(r.k)::int, max(r.units)::int, max(r.list_price)::float8,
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
		return "", fmt.Errorf("compare list prices: %w", err)
	}
	defer rows.Close()
	differs, missing := false, false
	used := map[int]int{} // units of the replaced sale already taken over, per product, size and price
	for rows.Next() {
		var n int
		var known, same bool
		var key, units *int
		var takenList, list *float64
		if err := rows.Scan(&n, &known, &key, &units, &takenList, &same, &list); err != nil {
			return "", fmt.Errorf("compare list prices: %w", err)
		}
		line := &in.Items[idx[n-1]]
		if valueOnly[n-1] {
			line.giftListPrice = list // nil when the item is not in the price list
			continue
		}
		var marks []string
		qty := line.Quantity
		if key != nil && used[*key]+qty <= *units {
			used[*key] += qty
			list = takenList
		} else if same {
			continue
		}
		if list != nil {
			line.listPrice = list
			differs = true
			marks = append(marks, PriceMarkListDiffers)
		}
		if !known {
			missing = true // in a replacement too; a list price it takes over stays with it
			marks = append(marks, PriceMarkNotInList)
		}
		line.mark = strings.Join(marks, ",")
	}
	if err := rows.Err(); err != nil {
		return "", fmt.Errorf("compare list prices: %w", err)
	}
	if in.copiedLines {
		return in.replacedPriceReason, nil
	}
	var reasons []string
	if differs {
		reasons = append(reasons, PriceMarkListDiffers)
	}
	if missing {
		reasons = append(reasons, PriceMarkNotInList)
	}
	return strings.Join(reasons, ","), nil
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
var copiedLineMarks = append([]string{PriceMarkListDiffers, PriceMarkNotInList}, copiedGiftMarks...)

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
