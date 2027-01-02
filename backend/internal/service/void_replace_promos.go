package service

// A Backoffice replacement never changes items, only payment lines and the customer, so it must
// price like the original did. Orders do not store which promotions applied, so they are recovered
// from what the sale did leave behind (see recoverPromotions and markRewardLines) and then priced
// again by the normal sale path at the ORIGINAL sale's time.

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"maps"
	"math"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/apperr"
)

// manualDiscountLabel is the breakdown label the POS gives the cashier's manual discount.
const manualDiscountLabel = "Diskon Manual"

// warnPromoNotReproduced is the discount_warning_reason of a replacement whose original promotions
// (or some of them) could not be reproduced exactly, so a reviewer sees it next to the correction.
const warnPromoNotReproduced = "promo_not_reproduced"

// ErrVoidReplacementPromoChanged refuses a Backoffice replacement that does not hold the lines of the
// original, which would leave stock out of step with the goods the customer actually took.
var ErrVoidReplacementPromoChanged = apperr.New(apperr.Conflict,
	"Promo pada transaksi ini sudah berubah sehingga item pengganti tidak sama dengan aslinya. Buat penggantinya di POS.")

// rewardGrantUnits is the promo_reward_grants rows of one order, per promotion, product and size.
type rewardGrantUnits struct {
	PromotionID, ProductID, VariantSize string
	Units                               int
	Prices                              map[int64]int // units granted at each price, in whole rupiah
}

// markRewardLines flags, in a copy of items, the lines that carried a reward grant (a BXGY free or
// discounted unit, a bundle-freed unit) so the sale path re-validates and re-grants them. groups
// is the stored refund_group per line. A grant's lines are, for the same product and size, the ones
// that name that promotion, under whatever group they are stored (promotions that share a paid line
// share one), and the ones without a name in the promotion's group ("bxgy:<promo>:n" /
// "bundle:<promo>:n"): first the lines that name it, among them those sold at a price the grants
// have (for as many units as were granted at it), then those in its own group, then the cheapest
// (the reward is priced below its paid anchors), until the grant's units are covered exactly. The
// price only orders the lines: a grant's price can differ from its line's, as in a bundle. A grant that cannot be covered exactly is returned in unrecovered and its lines stay plain (their stored
// prices still count, but no grant row or reward group is written for them).
func markRewardLines(items []OrderItem, groups []string, grants []rewardGrantUnits) ([]OrderItem, []rewardGrantUnits) {
	out := append([]OrderItem(nil), items...)
	var unrecovered []rewardGrantUnits
	for _, g := range grants {
		inGroup := func(i int) bool {
			return strings.HasPrefix(groups[i], "bxgy:"+g.PromotionID+":") || strings.HasPrefix(groups[i], "bundle:"+g.PromotionID+":")
		}
		var cand []int
		for i, it := range out {
			mine := it.storedPromo == g.PromotionID || it.storedPromo == "" && inGroup(i)
			if mine && !it.IsReward && it.ProductID == g.ProductID && it.VariantSize == g.VariantSize {
				cand = append(cand, i)
			}
		}
		sort.SliceStable(cand, func(a, b int) bool {
			x, y := out[cand[a]], out[cand[b]]
			if named := x.storedPromo == g.PromotionID; named != (y.storedPromo == g.PromotionID) {
				return named
			}
			if own := inGroup(cand[a]); own != inGroup(cand[b]) {
				return own
			}
			return x.Price < y.Price
		})
		left := maps.Clone(g.Prices)
		atPrice := map[int]bool{}
		for _, i := range cand {
			price := int64(math.Round(out[i].Price))
			if out[i].storedPromo == g.PromotionID && out[i].Quantity <= left[price] {
				atPrice[i] = true
				left[price] -= out[i].Quantity
			}
		}
		sort.SliceStable(cand, func(a, b int) bool { return atPrice[cand[a]] && !atPrice[cand[b]] })
		remaining := g.Units
		var chosen []int
		for _, i := range cand {
			if out[i].Quantity <= remaining {
				chosen = append(chosen, i)
				remaining -= out[i].Quantity
			}
		}
		if remaining != 0 {
			unrecovered = append(unrecovered, g)
			continue
		}
		for _, i := range chosen {
			out[i].IsReward, out[i].RewardPromotionID = true, g.PromotionID
		}
	}
	return out, unrecovered
}

// breakdownLabels returns the labels of the sale's discount components that took money off, minus
// the manual discount and the discount codes (those are re-applied from their own columns).
func breakdownLabels(breakdown []byte, codes []string) []string {
	var parts []struct {
		Label  string  `json:"label"`
		Amount float64 `json:"amount"`
	}
	if len(breakdown) == 0 || json.Unmarshal(breakdown, &parts) != nil {
		return nil
	}
	isCode := map[string]bool{}
	for _, c := range codes {
		isCode[c] = true
	}
	var out []string
	for _, p := range parts {
		if p.Amount > 0 && p.Label != "" && p.Label != manualDiscountLabel && !isCode[p.Label] {
			out = append(out, p.Label)
		}
	}
	return out
}

// loadRewardGrantUnits reads the order's reward grants, one row per unit, grouped.
func loadRewardGrantUnits(ctx context.Context, tx pgx.Tx, orderID string) ([]rewardGrantUnits, error) {
	rows, err := tx.Query(ctx,
		`SELECT promotion_id::text, product_id::text, variant_size, round(reward_price)::bigint, count(*)::int
		   FROM promo_reward_grants WHERE order_id=$1 GROUP BY 1,2,3,4 ORDER BY 1,2,3,4`, orderID)
	if err != nil {
		return nil, fmt.Errorf("load reward grants: %w", err)
	}
	defer rows.Close()
	var out []rewardGrantUnits
	for rows.Next() {
		var g rewardGrantUnits
		var price int64
		var units int
		if err := rows.Scan(&g.PromotionID, &g.ProductID, &g.VariantSize, &price, &units); err != nil {
			return nil, err
		}
		last := len(out) - 1
		if last < 0 || out[last].PromotionID != g.PromotionID || out[last].ProductID != g.ProductID || out[last].VariantSize != g.VariantSize {
			g.Prices = map[int64]int{}
			out = append(out, g)
			last++
		}
		out[last].Units += units
		out[last].Prices[price] += units
	}
	return out, rows.Err()
}

// recoverPromotionIDs names the promotions the original sale applied: the promotions behind its
// reward grants, plus every discount component (by label) that matches exactly one active,
// non-code-only promotion of that name that already existed when the sale was made. A label that matches none or several cannot be told apart, so
// that promotion is not re-applied and its value lands in the replacement's "Penyesuaian koreksi"
// (the total is forced to the original's). Those labels are returned for the log.
func recoverPromotionIDs(ctx context.Context, tx pgx.Tx, soldAt time.Time, rewardPromoIDs []string, breakdown []byte, codes []string) (ids, unmatched []string, err error) {
	seen := map[string]bool{}
	add := func(id string) {
		if !seen[id] {
			seen[id] = true
			ids = append(ids, id)
		}
	}
	named := map[string]bool{} // names of the promotions already recovered through a grant
	for _, id := range rewardPromoIDs {
		add(id)
		var name string
		if e := tx.QueryRow(ctx, `SELECT name FROM promotions WHERE id=$1`, id).Scan(&name); e == nil {
			named[name] = true
		} else if e != pgx.ErrNoRows {
			return nil, nil, e
		}
	}
	for _, label := range breakdownLabels(breakdown, codes) {
		if named[label] {
			continue
		}
		rows, e := tx.Query(ctx,
			`SELECT id::text FROM promotions WHERE name=$1 AND is_active=true AND NOT COALESCE(code_only,false) AND created_at <= $2`, label, soldAt)
		if e != nil {
			return nil, nil, fmt.Errorf("match promotion by name: %w", e)
		}
		var match []string
		for rows.Next() {
			var id string
			if e := rows.Scan(&id); e != nil {
				rows.Close()
				return nil, nil, e
			}
			match = append(match, id)
		}
		rows.Close()
		if e := rows.Err(); e != nil {
			return nil, nil, e
		}
		if len(match) == 1 {
			add(match[0])
		} else {
			unmatched = append(unmatched, label)
		}
	}
	return ids, unmatched, nil
}

// spinPromotions is the set of spin wheel promotions the rebuilt lines name.
func spinPromotions(ctx context.Context, tx pgx.Tx, items []OrderItem) (map[string]bool, error) {
	probe := append([]OrderItem(nil), items...)
	for i := range probe {
		probe[i].IsReward, probe[i].RewardPromotionID = probe[i].storedPromo != "", probe[i].storedPromo
	}
	if err := markSpinWheelLines(ctx, tx, probe); err != nil {
		return nil, err
	}
	out := map[string]bool{}
	for _, it := range probe {
		if it.spinPrize {
			out[it.RewardPromotionID] = true
		}
	}
	return out, nil
}

// restoreGiftLines returns a copy of the rebuilt lines in which every line that named a promotion in
// the replaced sale is a gift again. A line matched to a grant already is one (hadGrant). The lines
// of a promotion whose grant could not be recovered stay plain.
func restoreGiftLines(items []OrderItem, unrecovered []rewardGrantUnits) []OrderItem {
	lost := map[string]bool{}
	for _, g := range unrecovered {
		lost[g.PromotionID] = true
	}
	out := append([]OrderItem(nil), items...)
	for i := range out {
		out[i].hadGrant = out[i].IsReward
		if p := out[i].storedPromo; p != "" && !out[i].IsReward && !lost[p] {
			out[i].IsReward, out[i].RewardPromotionID = true, p
		}
	}
	return out
}

// rewardPromosStillHold returns the promotions whose flagged reward lines the sale path would not
// confirm now (resolveRewardLines / resolveBundleLines): the promotion is inactive or no longer that kind,
// the reward product or size is inactive, or the quota no longer holds under today's config. It
// mirrors those resolvers' entitlement checks without writing anything. Only lines that had a grant
// are checked; a gift without one, named or not, is neither checked nor counted as a paid unit.
func rewardPromosStillHold(ctx context.Context, tx pgx.Tx, outletID string, items []OrderItem) (map[string]bool, error) {
	var paid []LineItem
	byPromo := map[string][]OrderItem{}
	var order []string
	for _, it := range items {
		if it.IsReward && it.RewardPromotionID != "" {
			if !it.hadGrant {
				continue
			}
			if _, seen := byPromo[it.RewardPromotionID]; !seen {
				order = append(order, it.RewardPromotionID)
			}
			byPromo[it.RewardPromotionID] = append(byPromo[it.RewardPromotionID], it)
			continue
		}
		if it.soldAsGift {
			continue
		}
		paid = append(paid, LineItem{ProductID: it.ProductID, VariantSize: it.VariantSize, Price: it.Price, Quantity: it.Quantity, Subtotal: it.Subtotal})
	}
	broken := map[string]bool{}
	for _, promo := range order {
		ok, err := promoRewardsHold(ctx, tx, outletID, promo, byPromo[promo], paid)
		if err != nil {
			return nil, err
		}
		if !ok {
			broken[promo] = true
		}
	}
	return broken, nil
}

// promoRewardsHold reports whether every reward line of one promotion would be confirmed.
func promoRewardsHold(ctx context.Context, tx pgx.Tx, outletID, promo string, lines []OrderItem, paid []LineItem) (bool, error) {
	spec, _, _, _, found, err := (*OrderService)(nil).loadPromoSpec(ctx, tx, promo, PromoEvalContext{})
	if err != nil || !found {
		return false, err
	}
	if spec.Kind != DiscountBuyXGetY && spec.Kind != DiscountBundle {
		return false, nil
	}
	honored := 0
	var units []bundleFreedUnit
	for _, it := range lines {
		cat, err := loadRewardCatalog(ctx, tx, outletID, it.ProductID, it.VariantSize, nil)
		if err != nil || !cat.found {
			return false, err
		}
		if spec.Kind == DiscountBundle {
			for n := 0; n < it.Quantity; n++ {
				units = append(units, bundleFreedUnit{ProductID: it.ProductID, VariantSize: it.VariantSize, FullPrice: cat.fullPrice})
			}
			continue
		}
		cfg := spec.BXGY
		if cfg == nil || bxgyKeysOverlap(cfg) {
			return false, nil
		}
		entitled, _ := rewardLineEntitled(cfg, paid, honored, it.ProductID, it.VariantSize, cat.fullPrice)
		if !entitled || honored+it.Quantity > bxgyRewardDue(cfg, paid) {
			return false, nil
		}
		honored += it.Quantity
	}
	if spec.Kind == DiscountBundle {
		sets, _ := bundleSets(spec.Bundle, paid, units, 0)
		return sets > 0, nil
	}
	return true, nil
}

// applyRecoveredPromotions fills the replacement's promotion ids and reward flags from the stored
// order. groups is the stored refund_group per line of in.Items. A gift line that had no reward grant
// (the sale could not confirm it) comes back as a gift of its promotion, so the sale path marks it
// again. A spin prize always comes back as one: the sale path judges it and never drops its grant.
// A reward line with a grant that the sale path would not confirm today stays a plain line at its stored price (the unit was handed over; the total is forced
// to the original's), and the replacement is flagged promo_not_reproduced, as is any promotion that
// cannot be matched.
func applyRecoveredPromotions(ctx context.Context, tx pgx.Tx, orderID string, in CreateOrderInput, groups []string) (CreateOrderInput, error) {
	grants, err := loadRewardGrantUnits(ctx, tx, orderID)
	if err != nil {
		return in, err
	}
	spin, err := spinPromotions(ctx, tx, in.Items)
	if err != nil {
		return in, err
	}
	var matched []rewardGrantUnits // the grants whose lines the stored groups identify
	for _, g := range grants {
		if !spin[g.PromotionID] {
			matched = append(matched, g)
		}
	}
	items, unrecovered := markRewardLines(in.Items, groups, matched)
	items = restoreGiftLines(items, unrecovered)
	broken, err := rewardPromosStillHold(ctx, tx, in.OutletID, items)
	if err != nil {
		return in, err
	}
	if len(broken) > 0 {
		for i := range items {
			if broken[items[i].RewardPromotionID] {
				items[i].IsReward, items[i].RewardPromotionID = false, ""
			}
		}
	}
	codes := in.DiscountCodes
	if len(codes) == 0 && in.DiscountCode != "" {
		codes = []string{in.DiscountCode}
	}
	// A promotion that one of the copied codes is linked to is applied through that code: naming it
	// here too would make the sale path skip the code as redundant and lose the code's usage.
	linked, err := codeLinkedPromotions(ctx, tx, orderID, codes)
	if err != nil {
		return in, err
	}
	// A spin wheel is not named to the sale path: it discounts nothing, its prize line names it, and
	// naming one that was switched off since would add a discount reason the replaced sale did not have.
	var rewardPromos []string
	for _, g := range grants {
		if !broken[g.PromotionID] && !linked[g.PromotionID] && !spin[g.PromotionID] {
			rewardPromos = append(rewardPromos, g.PromotionID)
		}
	}
	soldAt := time.Now()
	if in.EvalTime != nil {
		soldAt = *in.EvalTime
	}
	ids, unmatched, err := recoverPromotionIDs(ctx, tx, soldAt, rewardPromos, in.DiscountBreakdown, codes)
	if err != nil {
		return in, err
	}
	if len(unrecovered) > 0 || len(unmatched) > 0 || len(broken) > 0 {
		slog.Warn("void replacement: some promotions of the original could not be reproduced exactly; the gap goes to the correction",
			"order_id", orderID, "reward_grants_unmatched", len(unrecovered), "reward_promotions_broken", len(broken), "promotion_labels_unmatched", unmatched)
		in.warnReason = warnPromoNotReproduced
	}
	kept := ids[:0:0]
	for _, id := range ids {
		if !linked[id] {
			kept = append(kept, id)
		}
	}
	in.Items, in.PromotionIDs = items, kept
	return in, nil
}

// codeLinkedPromotions is the set of promotion ids the given discount codes are linked to.
func codeLinkedPromotions(ctx context.Context, tx pgx.Tx, orderID string, codes []string) (map[string]bool, error) {
	out := map[string]bool{}
	if len(codes) == 0 {
		return out, nil
	}
	kept, err := keptCodeNames(ctx, tx, orderID, codes)
	if err != nil {
		return nil, err
	}
	names := make([]string, len(codes))
	for i, code := range codes {
		if name, ok := kept[code]; ok {
			code = name
		}
		names[i] = code
	}
	rows, err := tx.Query(ctx, `SELECT promotion_id::text FROM discount_codes
		WHERE code = ANY($1) AND promotion_id IS NOT NULL`, names)
	if err != nil {
		return nil, fmt.Errorf("load code-linked promotions: %w", err)
	}
	defer rows.Close()
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		out[id] = true
	}
	return out, rows.Err()
}

// originalSaleTime is the time the FIRST sale of a replacement chain was made (a replacement made
// through Backoffice has no client time of its own, so its created_at is the fix time, not the sale
// time). Walks replaces_order_id to the root. created_at itself is never touched.
func originalSaleTime(ctx context.Context, tx pgx.Tx, orderID string) (time.Time, error) {
	var t time.Time
	err := tx.QueryRow(ctx, `
		WITH RECURSIVE chain AS (
		  SELECT id, replaces_order_id, COALESCE(client_created_at, created_at) AS t FROM orders WHERE id=$1
		  UNION ALL
		  SELECT o.id, o.replaces_order_id, COALESCE(o.client_created_at, o.created_at)
		    FROM orders o JOIN chain c ON o.id = c.replaces_order_id)
		SELECT t FROM chain WHERE replaces_order_id IS NULL`, orderID).Scan(&t)
	return t, err
}

// checkReplacementKeepsItems refuses (and so rolls back the whole void) when the replacement sale
// does not hold exactly the original's lines (product, size, quantity): the physical units were
// handed over, so keeping that sale would put stock out of step.
func checkReplacementKeepsItems(ctx context.Context, tx pgx.Tx, origID, replID string) error {
	var diff int
	err := tx.QueryRow(ctx, `
		SELECT count(*) FROM (
		  (SELECT product_id, variant_size, quantity FROM order_items WHERE order_id=$1
		   EXCEPT ALL SELECT product_id, variant_size, quantity FROM order_items WHERE order_id=$2)
		  UNION ALL
		  (SELECT product_id, variant_size, quantity FROM order_items WHERE order_id=$2
		   EXCEPT ALL SELECT product_id, variant_size, quantity FROM order_items WHERE order_id=$1)) d`,
		origID, replID).Scan(&diff)
	if err != nil {
		return fmt.Errorf("compare replacement lines: %w", err)
	}
	if diff > 0 {
		return ErrVoidReplacementPromoChanged
	}
	return nil
}
