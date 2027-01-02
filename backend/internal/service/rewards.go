package service

import (
	"context"
	"errors"
	"fmt"
	"math"
	"strings"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/write"
)

// rewardLineAllowed reports whether a reward line's chosen item is on the
// condition's menu: listed as the whole product ("pid") or the exact variant
// ("pid|size"). SP-CRM-9b composite entries.
func rewardLineAllowed(menu []string, productID, size string) bool {
	if contains(menu, productID) {
		return true
	}
	return size != "" && contains(menu, variantKey(productID, size))
}

// rewardCatalog is one reward product's catalog identity: server name + per-unit
// full (normal) price, looked up by (productId, variantSize). found=false means the
// item was not in the list (gone or switched off) → the reward line is unfulfillable.
type rewardCatalog struct {
	name      string
	fullPrice float64
	found     bool
}

// loadRewardCatalog fetches the product's name + variant price at this outlet (its own price,
// else the general one, as the tablet's catalog shows it). A reward line whose product is
// inactive or whose variant no longer exists is treated as invalid. With a time at (the
// proven time of a sale) the price is the one of then, and a size that had one then is found,
// also when it has been deleted or renamed since. An inactive product is never found: the price
// history does not say when it was switched off.
func loadRewardCatalog(ctx context.Context, tx pgx.Tx, outletID, productID, size string, at *time.Time) (rewardCatalog, error) {
	var name string
	var active bool
	var today *float64 // nil = the product has no such size today
	e := tx.QueryRow(ctx, `
		SELECT p.name, p.is_active, COALESCE(op.price, v.price)::float8
		  FROM products p
		  LEFT JOIN product_variants v ON v.product_id = p.id AND v.size = $2
		  LEFT JOIN outlet_variant_price op
		    ON op.outlet_id = $3 AND op.product_id = v.product_id AND op.variant_size = v.size
		 WHERE p.id = $1`,
		productID, size, outletID).Scan(&name, &active, &today)
	if errors.Is(e, pgx.ErrNoRows) {
		return rewardCatalog{}, nil // unfulfillable, not a hard error
	}
	if e != nil {
		return rewardCatalog{}, fmt.Errorf("load reward catalog: %w", e)
	}
	if !active {
		return rewardCatalog{}, nil
	}
	var c rewardCatalog
	if today != nil {
		c = rewardCatalog{name: name, fullPrice: *today, found: true}
	}
	if at == nil {
		return c, nil
	}
	pid, e := uuid.Parse(productID)
	if e != nil {
		return rewardCatalog{}, fmt.Errorf("load reward catalog: %w", e)
	}
	ref := variantRef{pid.String(), size}
	prices, e := loadItemPrices(ctx, tx, outletID, []variantRef{ref})
	if e != nil {
		return rewardCatalog{}, e
	}
	if then := prices[ref].at(at); len(then) > 0 {
		c = rewardCatalog{name: name, fullPrice: then[0], found: true}
	}
	return c, nil
}

// giftContext is what the promotion of a gift line is judged against: the sale's own time, outlet,
// subtotal and customer, and the promotions resolvePromos applied to the sale.
type giftContext struct {
	ec      PromoEvalContext
	applied map[string]bool // promotion ids, lower case
	sold    soldGifts       // a tablet's void replacement only
	copied  bool            // the lines of a Backoffice correction
	at      *time.Time      // the proven time of the sale (PriceTime), for the prices of then
}

// marksPrice reports whether gift lines sold at another price than the server's get a new mark for
// it. Copied lines never do (the marks of the replaced sale are copied instead), and neither do units
// the replaced sale had at that price.
func (gc giftContext) marksPrice(lines ...OrderItem) bool {
	return !gc.copied && !gc.sold.take(lines...)
}

// giftUnit is a gift of a promotion at a price: what a sale's gift lines are counted by.
type giftUnit struct {
	promoID, productID, size string
	price                    int64 // whole rupiah
}

// soldGifts counts the gift units of a replaced sale that a tablet's replacement may carry at their
// price without a new price mark.
type soldGifts map[giftUnit]int

// loadSoldGifts reads them for a replacement with a gift line that names a promotion. A replaced
// sale with any gift mark gives none: a gift marked there may never have had its price judged.
func loadSoldGifts(ctx context.Context, tx pgx.Tx, replacedID string, items []OrderItem) (soldGifts, error) {
	named := false
	for _, it := range items {
		named = named || it.IsReward && it.RewardPromotionID != ""
	}
	if replacedID == "" || !named {
		return nil, nil
	}
	rows, err := tx.Query(ctx, `
		SELECT i.reward_promotion_id::text, i.product_id::text, i.variant_size, round(i.price)::bigint, sum(i.quantity)::int
		  FROM order_items i JOIN orders o ON o.id = i.order_id
		 WHERE i.order_id = $1 AND i.reward_promotion_id IS NOT NULL
		   AND o.gift_warning_reason IS NULL
		 GROUP BY 1, 2, 3, 4`, replacedID)
	if err != nil {
		return nil, fmt.Errorf("load replaced gifts: %w", err)
	}
	defer rows.Close()
	out := soldGifts{}
	for rows.Next() {
		var u giftUnit
		var units int
		if err := rows.Scan(&u.promoID, &u.productID, &u.size, &u.price, &units); err != nil {
			return nil, fmt.Errorf("load replaced gifts: %w", err)
		}
		out[u] = units
	}
	if err := rows.Err(); err != nil {
		return nil, fmt.Errorf("load replaced gifts: %w", err)
	}
	return out, nil
}

// take uses up the units of all the lines, or of none, and reports whether it covered them.
func (s soldGifts) take(lines ...OrderItem) bool {
	need := soldGifts{}
	for _, it := range lines {
		u := giftUnit{it.RewardPromotionID, strings.ToLower(it.ProductID), it.VariantSize, int64(math.Round(it.Price))}
		if need[u] += it.Quantity; need[u] > s[u] {
			return false
		}
	}
	for u, units := range need {
		s[u] -= units
	}
	return true
}

// giftPromo is the promotion a gift line names, as it stands for this sale.
type giftPromo struct {
	spec         PromoSpec
	found, holds bool
}

// loadGiftPromo loads the promotion of a gift line. It holds when it is active, nothing in the sale's
// context speaks against it and, if it is code-only, a code of this sale reached it. An id that is no
// uuid is not found, so that this read cannot abort the sale's transaction.
func (s *OrderService) loadGiftPromo(ctx context.Context, tx pgx.Tx, promoID string, gc giftContext) (giftPromo, error) {
	if _, err := uuid.Parse(promoID); err != nil {
		return giftPromo{}, nil
	}
	spec, _, codeOnly, vio, found, err := s.loadPromoSpec(ctx, tx, promoID, gc.ec)
	if err != nil {
		return giftPromo{}, err
	}
	holds := found && len(vio) == 0 && (!codeOnly || gc.applied[strings.ToLower(promoID)])
	return giftPromo{spec: spec, found: found, holds: holds}, nil
}

// mark is the gift mark of a line whose promotion does not confirm it.
func (p giftPromo) mark() string {
	if !p.found {
		return GiftMarkPromoInactive
	}
	return GiftMarkPromoMismatch
}

// keepUnproven marks a gift line the server cannot confirm. The line stays as captured and keeps the
// promotion it names; no grant is written for it. An id that is no uuid cannot be stored and is left
// out.
func (it *OrderItem) keepUnproven(mark string) {
	it.giftMark = mark
	_, err := uuid.Parse(it.RewardPromotionID)
	it.rewardPromoOK = err == nil
}

// canonicalRewardPromos writes the promotion id of every line in the one form the database returns,
// so that it compares equal as text. An id that is no uuid stays as sent.
func canonicalRewardPromos(items []OrderItem) {
	for i := range items {
		if id, err := uuid.Parse(items[i].RewardPromotionID); err == nil {
			items[i].RewardPromotionID = id.String()
		}
	}
}

// resolveRewardLines judges each SP-Promo-3b buy_x_get_y reward line in in.Items against its
// promotion's get-set + earned quota, and emits one grant row per unit it confirms. Every line stays
// as captured: one it cannot confirm, and one confirmed at another price than the server's, is only
// marked. Returns grants (OrderID left blank for the caller to stamp).
func (s *OrderService) resolveRewardLines(ctx context.Context, tx pgx.Tx, in *CreateOrderInput, gc giftContext) ([]write.RewardGrantRow, error) {
	// Fast exit: no reward lines reference a promo → nothing to do (common case).
	any := false
	for _, it := range in.Items {
		if it.IsReward && it.RewardPromotionID != "" && !it.spinPrize {
			any = true
			break
		}
	}
	if !any {
		return nil, nil
	}

	// Paid (non-reward) lines drive the earned-quota math (hard contract: reward
	// lines must NOT count as buy units).
	var paid []LineItem
	for _, it := range in.Items {
		if it.IsReward || it.soldAsGift || it.BundleGroup > 0 { // bundle pieces never earn or anchor a reward
			continue
		}
		paid = append(paid, LineItem{ProductID: it.ProductID, VariantSize: it.VariantSize, Price: it.Price, Quantity: it.Quantity, Subtotal: it.Subtotal})
	}

	promos := map[string]giftPromo{}
	honored := map[string]int{} // promoID -> reward UNITS already honored this order
	var grants []write.RewardGrantRow

	// A rebuilt line that had a grant is judged first, so that one without cannot take its place in
	// the quota.
	order := make([]int, 0, len(in.Items))
	for _, granted := range []bool{true, false} {
		for i := range in.Items {
			if in.Items[i].hadGrant == granted {
				order = append(order, i)
			}
		}
	}
	for _, i := range order {
		it := &in.Items[i]
		if !it.IsReward || it.RewardPromotionID == "" || it.spinPrize { // spin prizes: resolveSpinWheelLines
			continue
		}
		p, ok := promos[it.RewardPromotionID]
		if !ok {
			var err error
			if p, err = s.loadGiftPromo(ctx, tx, it.RewardPromotionID, gc); err != nil {
				return nil, err
			}
			promos[it.RewardPromotionID] = p
		}
		// An SP-Promo-3b-bundle freed line belongs to its own resolver (resolveBundleLines).
		if p.found && p.spec.Kind == DiscountBundle {
			continue
		}
		cfg := p.spec.BXGY
		if !(p.holds || p.found && it.hadGrant) || p.spec.Kind != DiscountBuyXGetY || cfg == nil || bxgyKeysOverlap(cfg) {
			it.keepUnproven(p.mark())
			continue
		}
		cat, err := loadRewardCatalog(ctx, tx, in.OutletID, it.ProductID, it.VariantSize, gc.at)
		if err != nil {
			return nil, err
		}

		ok, net := false, 0.0
		if cat.found {
			ok, net = rewardLineEntitled(cfg, paid, honored[it.RewardPromotionID], it.ProductID, it.VariantSize, cat.fullPrice)
		}
		// Quantity-aware quota: a qty-N reward line needs N units of remaining quota.
		if !ok || honored[it.RewardPromotionID]+it.Quantity > bxgyRewardDue(cfg, paid) {
			it.keepUnproven(GiftMarkPromoMismatch)
			continue
		}

		honored[it.RewardPromotionID] += it.Quantity
		it.giftProven, it.rewardPromoOK = true, true
		if math.Round(it.Subtotal) != math.Round(net*float64(it.Quantity)) && gc.marksPrice(*it) {
			it.giftMark = GiftMarkPriceDiffers
		}
		it.group = &refundGroupInfo{kind: "bxgy", promoID: it.RewardPromotionID, bxgy: cfg}
		// Write one grant row per unit (qty-N reward line → N rows) so the audit
		// table is one-row-per-unit and downstream reporting can count simply.
		for range it.Quantity {
			grants = append(grants, write.RewardGrantRow{
				PromotionID: it.RewardPromotionID, ProductID: it.ProductID,
				ProductName: cat.name, VariantSize: it.VariantSize,
				FullPrice: cat.fullPrice, RewardPrice: it.Price, RewardValue: max(0, cat.fullPrice-it.Price),
			})
		}
	}
	return grants, nil
}

// resolveBundleLines judges each SP-Promo-3b-bundle freed line (IsReward with a bundle-type
// RewardPromotionID) against its promo's slots and emits one grant per unit it confirms. It never
// adds, removes or reprices a line (stock conservation: the POS already reduced the paid line qty
// when it added the reward line). The captured subtotals of one promo's freed lines are compared with
// the server's nets as a sum, because the tablet may group the units otherwise; when they differ the
// grants take the captured prices, and the price is marked only when no number of sets the cart
// allows gives the captured sum (bundleSets). Lines it cannot confirm are marked and get no grant.
// Partitioned from resolveRewardLines by promo type. Returns grants (OrderID stamped by the
// caller).
func (s *OrderService) resolveBundleLines(ctx context.Context, tx pgx.Tx, in *CreateOrderInput, gc giftContext) ([]write.RewardGrantRow, error) {
	// Discover the bundle promos referenced by reward lines (fast exit if none), in line order.
	promos := map[string]giftPromo{}
	var bundleIDs []string
	for _, it := range in.Items {
		if !it.IsReward || it.RewardPromotionID == "" {
			continue
		}
		if _, seen := promos[it.RewardPromotionID]; seen {
			continue
		}
		p, err := s.loadGiftPromo(ctx, tx, it.RewardPromotionID, gc)
		if err != nil {
			return nil, err
		}
		promos[it.RewardPromotionID] = p
		if p.found && p.spec.Kind == DiscountBundle {
			bundleIDs = append(bundleIDs, it.RewardPromotionID)
		}
	}
	if len(bundleIDs) == 0 {
		return nil, nil
	}

	// Paid (non-reward) lines are shared across all bundle promos in this order.
	var paid []LineItem
	for _, it := range in.Items {
		if it.IsReward || it.soldAsGift || it.BundleGroup > 0 { // bundle pieces never earn or anchor a reward
			continue
		}
		paid = append(paid, LineItem{ProductID: it.ProductID, VariantSize: it.VariantSize, Price: it.Price, Quantity: it.Quantity})
	}

	var grants []write.RewardGrantRow

	for _, promoID := range bundleIDs {
		p := promos[promoID]
		cfg := p.spec.Bundle

		// Collect this promo's freed lines (index + catalog name/full price) and expand
		// to per-unit inputs for the pure helper.
		type freedLine struct {
			idx       int
			name      string
			fullPrice float64
			qty       int
		}
		var lines []freedLine
		var units []bundleFreedUnit
		var captured float64
		hadGrant := false
		for _, it := range in.Items {
			hadGrant = hadGrant || it.IsReward && it.RewardPromotionID == promoID && it.hadGrant
		}
		valid := cfg != nil
		for i := range in.Items {
			it := &in.Items[i]
			if !it.IsReward || it.RewardPromotionID != promoID {
				continue
			}
			// Next to lines that had a grant, one without stays unconfirmed: it is no part of them.
			if hadGrant && !it.hadGrant {
				it.keepUnproven(GiftMarkPromoMismatch)
				continue
			}
			cat, err := loadRewardCatalog(ctx, tx, in.OutletID, it.ProductID, it.VariantSize, gc.at)
			if err != nil {
				return nil, err
			}
			if !cat.found {
				valid = false // unfulfillable variant → invalid bundle
			}
			captured += it.Subtotal
			lines = append(lines, freedLine{idx: i, name: cat.name, fullPrice: cat.fullPrice, qty: it.Quantity})
			for n := 0; n < it.Quantity; n++ {
				units = append(units, bundleFreedUnit{ProductID: it.ProductID, VariantSize: it.VariantSize, FullPrice: cat.fullPrice})
			}
		}

		var nets []float64
		fits := false
		if valid = valid && (p.holds || hadGrant); valid {
			var sets int
			sets, fits = bundleSets(cfg, paid, units, captured)
			nets, valid = bundleFreedNets(cfg, paid, units, sets)
		}
		if !valid {
			for _, ln := range lines {
				in.Items[ln.idx].keepUnproven(GiftMarkPromoMismatch)
			}
			continue
		}

		var sum float64
		for _, net := range nets {
			sum += net
		}
		differs := math.Round(captured) != math.Round(sum)
		markPrice := false
		if !fits {
			freed := make([]OrderItem, len(lines))
			for i, ln := range lines {
				freed[i] = in.Items[ln.idx]
			}
			markPrice = gc.marksPrice(freed...)
		}

		// One grant per unit. `nets` is aligned to `units` (qty-expanded, lines in order).
		u := 0
		for _, ln := range lines {
			it := &in.Items[ln.idx]
			for k := 0; k < ln.qty; k++ {
				net := nets[u]
				u++
				if differs {
					net = it.Price
				}
				grants = append(grants, write.RewardGrantRow{
					PromotionID: promoID, ProductID: it.ProductID,
					ProductName: ln.name, VariantSize: it.VariantSize,
					FullPrice: ln.fullPrice, RewardPrice: net, RewardValue: max(0, ln.fullPrice-net),
				})
			}
			if markPrice {
				it.giftMark = GiftMarkPriceDiffers
			}
			it.group = &refundGroupInfo{kind: "bundle", promoID: promoID, bundle: cfg}
			it.giftProven, it.rewardPromoOK = true, true
		}
	}
	return grants, nil
}

// rewardLineEntitled reports whether a reward line (product/size at fullPrice) is
// allowed for this buy_x_get_y promo given the PAID lines and how many reward
// units of this promo were already honored, and returns the net price to charge.
func rewardLineEntitled(c *BXGYConfig, paid []LineItem, alreadyHonored int, productID, size string, fullPrice float64) (bool, float64) {
	if c == nil || len(c.GetProductIDs) == 0 {
		return false, 0
	}
	if !keyMatchesLine(c.GetProductIDs, productID, size) {
		return false, 0
	}
	if alreadyHonored >= bxgyRewardDue(c, paid) {
		return false, 0
	}
	return true, bxgyRewardNet(c, fullPrice)
}

// variantKey is the composite "pid|size" key shared by the loyalty trigger set,
// the reward-fulfillment grant, and rewardLineAllowed — they must agree, so the
// format lives in one place. SP-CRM-9b.
func variantKey(productID, size string) string {
	return productID + "|" + size
}
