package ledger

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/jackc/pgx/v5"
)

// ConditionApplicationRow is one loyalty_condition_applications insert. Empty
// ConditionID encodes NULL (condition deleted between eval and write is impossible
// inside one tx, but the column is nullable for later ON DELETE SET NULL).
type ConditionApplicationRow struct {
	OrderID, CustomerID, ConditionID   string
	ConditionName, Trigger, RewardType string
	RewardValue                        float64
	PointsContributed                  int
	RewardProductIDs                   []string
	RewardYear                         int // outlet-local calendar year of a gift; 0 = NULL
}

// InsertConditionApplication appends one audit row inside the given order tx.
func InsertConditionApplication(ctx context.Context, tx pgx.Tx, a ConditionApplicationRow) error {
	var rpids string
	if len(a.RewardProductIDs) > 0 {
		b, err := json.Marshal(a.RewardProductIDs)
		if err != nil {
			return fmt.Errorf("marshal reward product ids: %w", err)
		}
		rpids = string(b)
	}
	_, err := tx.Exec(ctx,
		`INSERT INTO loyalty_condition_applications
		   (order_id, customer_id, condition_id, condition_name, trigger, reward_type,
		    reward_value, points_contributed, reward_product_ids, reward_year)
		 VALUES ($1,$2,NULLIF($3,'')::uuid,$4,$5,$6,$7,$8,NULLIF($9,'')::jsonb,NULLIF($10,0))`,
		a.OrderID, a.CustomerID, a.ConditionID, a.ConditionName, a.Trigger, a.RewardType,
		a.RewardValue, a.PointsContributed, rpids, a.RewardYear)
	if err != nil {
		return fmt.Errorf("insert condition application: %w", err)
	}
	return nil
}

// CopyGiftApplications gives a replacement the gift rows of the sale its lines come from: the
// nearest sale it replaces that has the same customer. The search goes back only over sales that a
// Backoffice correction copied; a tablet's replacement picked its own gifts. A row keeps its time
// and year, so a gift copied with its line stays taken and is not judged again. It keeps no
// condition id when the replacement already has a row for that condition.
func CopyGiftApplications(ctx context.Context, tx pgx.Tx, fromOrder, toOrder string) error {
	_, err := tx.Exec(ctx,
		`WITH RECURSIVE chain AS (
		   SELECT o.id, o.replaces_order_id, o.customer_id, 0 AS depth FROM orders o WHERE o.id = $1
		   UNION ALL
		   SELECT p.id, p.replaces_order_id, p.customer_id, c.depth + 1
		     FROM chain c
		     JOIN order_voids v ON v.replacement_order_id = c.id AND v.source = 'backoffice'
		     JOIN orders p ON p.id = c.replaces_order_id)
		 INSERT INTO loyalty_condition_applications
		   (order_id, customer_id, condition_id, condition_name, trigger, reward_type, reward_value,
		    points_contributed, reward_product_ids, reward_year, created_at)
		 SELECT r.id, r.customer_id,
		        CASE WHEN EXISTS (SELECT 1 FROM loyalty_condition_applications own
		                           WHERE own.order_id = r.id AND own.condition_id = a.condition_id)
		             THEN NULL ELSE a.condition_id END,
		        a.condition_name, a.trigger, a.reward_type, a.reward_value,
		        0, a.reward_product_ids, a.reward_year, a.created_at
		   FROM loyalty_condition_applications a JOIN orders r ON r.id = $2
		  WHERE a.order_id = (SELECT c.id FROM chain c WHERE c.customer_id = r.customer_id ORDER BY c.depth LIMIT 1)
		    AND a.reward_type = 'product_reward'`,
		fromOrder, toOrder)
	if err != nil {
		return fmt.Errorf("copy gift applications: %w", err)
	}
	return nil
}

// RewardGrantRow is one promo_reward_grants insert. Written inside the order tx
// for every BXGY (buy-X-get-Y) free item granted at checkout.
type RewardGrantRow struct {
	OrderID, PromotionID, ProductID, ProductName, VariantSize string
	FullPrice, RewardPrice, RewardValue                       float64
}

// InsertRewardGrant appends one promo reward grant row inside the given order tx.
func InsertRewardGrant(ctx context.Context, tx pgx.Tx, r RewardGrantRow) error {
	_, err := tx.Exec(ctx, `
		INSERT INTO promo_reward_grants
		  (order_id, promotion_id, product_id, product_name, variant_size,
		   full_price, reward_price, reward_value)
		VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
		r.OrderID, r.PromotionID, r.ProductID, r.ProductName, r.VariantSize,
		r.FullPrice, r.RewardPrice, r.RewardValue)
	if err != nil {
		return fmt.Errorf("insert reward grant: %w", err)
	}
	return nil
}
