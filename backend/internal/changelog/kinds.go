package changelog

import (
	"encoding/json"

	"github.com/mandalika/pos-backend/internal/receiptlink"
)

// Kind is one type of record the log follows: how to lock it and which fields to read. The snapshot
// is one fixed list of fields, read from the database because the server keeps or replaces some of
// what a request sends. It returns a label and a JSON object of the fields.
type Kind struct {
	Type       string // entity_type of the rows
	action     string // "" = created, updated or deleted, from what existed
	single     bool   // one record per deployment: the snapshot takes no id
	lock       string
	lockDelete string
	snapshot   string
	extra      func() []any // parameters of the snapshot after the id
	// ignore names the columns of the tables read that are not logged, as "table.column".
	ignore []string
}

func (k Kind) args() []any {
	if k.extra == nil {
		return nil
	}
	return k.extra()
}

// byID sets the two row locks of a table: the one its UPDATE takes and the one its DELETE takes.
func byID(table string, k Kind) Kind {
	k.lock = `SELECT 1 FROM ` + table + ` WHERE id=$1 FOR NO KEY UPDATE`
	k.lockDelete = `SELECT 1 FROM ` + table + ` WHERE id=$1 FOR UPDATE`
	return k
}

// bySingle sets the two row locks of a table that holds the one row with id 1.
func bySingle(table string, k Kind) Kind {
	k.single = true
	k.lock = `SELECT 1 FROM ` + table + ` WHERE id=1 FOR NO KEY UPDATE`
	k.lockDelete = `SELECT 1 FROM ` + table + ` WHERE id=1 FOR UPDATE`
	return k
}

// jsonList is the SQL for a JSON list column, which may hold SQL NULL or JSON null.
func jsonList(col string) string {
	return `CASE WHEN jsonb_typeof(` + col + `)='array' THEN ` + col + ` ELSE '[]'::jsonb END`
}

// User: an account and its rights. No column of a password or a PIN is read. The outlets are the
// ones the API shows, so rows left over from an earlier role are not logged as changes.
var User = byID("users", Kind{
	Type: "user",
	snapshot: `SELECT u.display_name, jsonb_build_object(
		'name', u.display_name, 'email', u.email, 'role', u.role, 'homeOutlet', u.outlet_id::text,
		'allOutlets', u.role = 'manager' AND u.all_outlets,
		'extraOutlets', CASE WHEN u.role = 'manager' AND NOT u.all_outlets AND u.outlet_id IS NOT NULL THEN
		  ARRAY(SELECT uo.outlet_id::text FROM user_outlets uo WHERE uo.user_id = u.id AND uo.outlet_id <> u.outlet_id)
		  ELSE '{}'::text[] END,
		'permissions', ARRAY(SELECT up.permission FROM user_permissions up WHERE up.user_id = u.id))
		FROM users u WHERE u.id = $1`,
	// The password and PIN columns are secrets; the two versions and dates follow from a change that is
	// logged by itself; the photo is no right.
	ignore: []string{"users.id", "users.password_hash", "users.receive_pin_hash", "users.receive_pin_set_at",
		"users.refresh_revoked_before", "users.perm_version", "users.photo_url", "users.created_at",
		"user_permissions.user_id", "user_outlets.user_id"},
})

// Role: a custom role.
var Role = byID("custom_roles", Kind{
	Type: "role",
	snapshot: `SELECT r.name, jsonb_build_object('name', r.name,
		'permissions', ARRAY(SELECT p.permission FROM custom_role_permissions p WHERE p.role_id = r.id))
		FROM custom_roles r WHERE r.id = $1`,
	ignore: []string{"custom_roles.id", "custom_roles.created_at", "custom_role_permissions.role_id"},
})

// Product: the product and its sizes. A size that exists twice is numbered.
var Product = byID("products", Kind{
	Type: "product",
	snapshot: `SELECT p.name, jsonb_build_object(
		'name', p.name, 'brand', p.brand, 'category', p.category_id::text, 'description', p.description,
		'sellable', p.sellable, 'isActive', p.is_active, 'isFeatured', p.is_featured, 'isFavourite', p.is_favourite,
		'price', s.price, 'sku', s.sku, 'barcode', s.barcode, 'variantActive', s.active)
		FROM products p, LATERAL (
		  SELECT jsonb_object_agg(v.k, v.price) AS price, jsonb_object_agg(v.k, v.sku) AS sku,
		         jsonb_object_agg(v.k, v.barcode) AS barcode, jsonb_object_agg(v.k, v.is_active) AS active
		    FROM (SELECT CASE WHEN count(id) OVER (PARTITION BY size) > 1
		                      THEN size || ' #' || row_number() OVER (PARTITION BY size ORDER BY id) ELSE size END AS k,
		                 price, sku, barcode, is_active
		            FROM product_variants WHERE product_id = p.id) v) s
		WHERE p.id = $1`,
	ignore: []string{"products.id", "products.created_at", "products.images", "products.image_url", "products.upc",
		"products.erp_group_key",
		"product_variants.id", "product_variants.product_id", "product_variants.stock", "product_variants.erp_slug",
		"product_variants.erp_synced_at", "product_variants.erp_name", "product_variants.erp_category"},
})

// OutletPrice: a product's prices and switched-off sizes per outlet.
var OutletPrice = byID("products", Kind{
	Type: "outlet_price",
	snapshot: `SELECT p.name, jsonb_build_object(
		'price', (SELECT jsonb_object_agg(x.outlet_id, x.sizes) FROM (
		  SELECT outlet_id::text AS outlet_id, jsonb_object_agg(variant_size, price) AS sizes
		    FROM outlet_variant_price WHERE product_id = p.id GROUP BY outlet_id) x),
		'unavailable', ARRAY(SELECT outlet_id::text || '|' || variant_size
		    FROM outlet_variant_stock WHERE product_id = p.id AND NOT available))
		FROM products p WHERE p.id = $1`,
	// Stock and its levels belong to Inventori, which keeps its own history.
	ignore: []string{"outlet_variant_price.product_id", "outlet_variant_stock.product_id",
		"outlet_variant_stock.stock", "outlet_variant_stock.par_level", "outlet_variant_stock.max_level"},
})

// BundlePrice: every group's bundle prices and each outlet's group. The writer holds the revision
// row, so there is nothing to lock.
var BundlePrice = Kind{
	Type: "bundle_price", single: true,
	snapshot: `SELECT '', jsonb_build_object(
		'price', (SELECT jsonb_object_agg(g.group_id, g.lines) FROM (
		  SELECT l.group_id, jsonb_object_agg(l.line_name, l.sizes) AS lines FROM (
		    SELECT group_id::text AS group_id, COALESCE(NULLIF(line, ''), 'Semua lini') AS line_name,
		           jsonb_object_agg(size, price) AS sizes FROM bundle_prices GROUP BY 1, 2) l
		   GROUP BY l.group_id) g),
		'priceGroup', (SELECT jsonb_object_agg(o.id::text, COALESCE(o.price_group_id, d.id)::text)
		   FROM outlets o, price_groups d WHERE d.is_default))`,
	ignore: []string{"bundle_prices.updated_at", "bundle_prices.updated_by"},
}

// PriceGroup: one bundle price group and its prices.
var PriceGroup = byID("price_groups", Kind{
	Type: "bundle_price",
	snapshot: `SELECT g.name, jsonb_build_object('name', g.name,
		'price', (SELECT jsonb_object_agg(l.line_name, l.sizes) FROM (
		  SELECT COALESCE(NULLIF(line, ''), 'Semua lini') AS line_name, jsonb_object_agg(size, price) AS sizes
		    FROM bundle_prices WHERE group_id = g.id GROUP BY 1) l))
		FROM price_groups g WHERE g.id = $1`,
	// is_default is set by a migration only; sort_order is the order of the list.
	ignore: []string{"price_groups.id", "price_groups.is_default", "price_groups.sort_order",
		"price_groups.created_at", "price_groups.updated_at"},
})

// Promotion: the promotion and the rules of its type.
var Promotion = byID("promotions", Kind{
	Type: "promotion",
	snapshot: `SELECT p.name, jsonb_build_object(
		'name', p.name, 'description', p.description, 'type', p.type, 'value', p.value, 'minPurchase', p.min_purchase,
		'products', ` + jsonList("p.applicable_product_ids") + `,
		'variantKeys', ` + jsonList("p.applicable_variant_keys") + `,
		'variantSizes', ` + jsonList("p.applicable_variant_sizes") + `,
		'outlets', ` + jsonList("p.outlet_ids") + `,
		'combinable', p.combinable,
		'combinableWith', ` + jsonList("p.combinable_with") + `,
		'activeFromHour', p.active_from_hour, 'activeToHour', p.active_to_hour,
		'activeDays', ` + jsonList("p.active_days") + `,
		'isActive', p.is_active, 'startDate', p.start_date, 'endDate', p.end_date,
		'codeOnly', p.code_only, 'autoApply', p.auto_apply,
		'rules', COALESCE(p.bxgy_config, p.tiered_config, p.bundle_config, p.bundle_discount_config, p.spin_wheel_config))
		FROM promotions p WHERE p.id = $1`,
	ignore: []string{"promotions.id", "promotions.created_at", "promotions.version"},
})

// Code: a discount code. Of an assigned customer only the id is read.
var Code = byID("discount_codes", Kind{
	Type: "discount_code",
	snapshot: `SELECT d.code, jsonb_build_object(
		'code', d.code, 'promotion', d.promotion_id::text, 'type', d.type, 'value', d.value,
		'minPurchase', d.min_purchase, 'usageLimit', d.usage_limit, 'isActive', d.is_active,
		'startDate', d.start_date, 'endDate', d.end_date, 'combinable', d.combinable,
		'perCustomerLimit', d.per_customer_limit, 'customerId', d.customer_id::text)
		FROM discount_codes d WHERE d.id = $1`,
	// usage_count follows sales, which write nothing into the log.
	ignore: []string{"discount_codes.id", "discount_codes.created_at", "discount_codes.version",
		"discount_codes.usage_count", "discount_codes.retired_code_hash"},
})

// Settings: the app settings with the WhatsApp text and the receipt page. Payment methods are read
// by their id, so a change of order alone is not logged.
var Settings = bySingle("app_settings", Kind{
	Type: "settings",
	// No stored receipt page means the default texts; without them the first edit would list them all.
	extra: func() []any {
		raw, err := json.Marshal(receiptlink.StoredFrom(receiptlink.DefaultPageText()))
		if err != nil {
			panic(err) // fixed texts, flags and a map of texts
		}
		return []any{string(raw)}
	},
	snapshot: `SELECT '', jsonb_build_object(
		'taxEnabled', tax_enabled, 'taxRate', tax_rate, 'roundingEnabled', rounding_enabled,
		'roundingType', rounding_type, 'roundingAmount', rounding_amount, 'roundingDirection', rounding_direction,
		'roundingApplyToTax', rounding_apply_to_tax, 'autoOpenShift', auto_open_shift,
		'allowNegativeStock', allow_negative_stock,
		'paymentMethods', (SELECT jsonb_object_agg(m->>'id', m - 'id')
		   FROM jsonb_array_elements(` + jsonList("payment_methods") + `) m WHERE m->>'id' IS NOT NULL),
		'receipt', receipt, 'receiveApproverRoles', receive_approver_roles,
		'documents', jsonb_build_object('logoUrl', documents_logo_url, 'brandName', documents_brand_name,
		   'addressLines', documents_address_lines, 'phone', documents_phone, 'npwp', documents_npwp),
		'recipesEnabled', recipes_enabled, 'splitTenderEnabled', split_tender_enabled,
		'voidWindowDays', void_window_days, 'loginHistoryDays', login_history_days,
		'deadStockDays', dead_stock_days, 'leadTimeDays', lead_time_days, 'coverDays', cover_days,
		'safetyDays', safety_days, 'inventoryApprovalRequired', inventory_approval_required,
		'waReceiptTemplate', wa_receipt_template, 'receiptPage', COALESCE(receipt_page, $1::jsonb))
		FROM app_settings WHERE id = 1`,
	ignore: []string{"app_settings.id", "app_settings.split_tender_enabled_at", "app_settings.receipt_page_version"},
})

// Loyalty: the loyalty settings.
var Loyalty = bySingle("loyalty_settings", Kind{
	Type: "loyalty",
	snapshot: `SELECT '', jsonb_build_object('enabled', enabled, 'tierEnabled', tier_enabled,
		'pointsPerThousand', points_per_thousand, 'redemptionRate', redemption_rate)
		FROM loyalty_settings WHERE id = 1`,
	ignore: []string{"loyalty_settings.id"},
})

// LoyaltyCondition: one loyalty rule.
var LoyaltyCondition = byID("loyalty_conditions", Kind{
	Type: "loyalty",
	snapshot: `SELECT c.name, jsonb_build_object(
		'name', c.name, 'type', c.type, 'trigger', c.trigger, 'rewardType', c.reward_type, 'rewardValue', c.reward_value,
		'rewardProductIds', ` + jsonList("c.reward_product_ids") + `,
		'campaignStartDate', c.campaign_start_date, 'campaignEndDate', c.campaign_end_date,
		'activeDays', ` + jsonList("c.active_days") + `,
		'applicableProductIds', ` + jsonList("c.applicable_product_ids") + `,
		'minimumSpend', c.minimum_spend, 'isActive', c.is_active)
		FROM loyalty_conditions c WHERE c.id = $1`,
	ignore: []string{"loyalty_conditions.id", "loyalty_conditions.created_at"},
})

// Outlet: an outlet's own data.
var Outlet = byID("outlets", Kind{
	Type: "outlet",
	snapshot: `SELECT o.name, jsonb_build_object(
		'name', o.name, 'code', o.code, 'address', o.address, 'phone', o.phone, 'logoUrl', o.logo_url,
		'isActive', o.is_active, 'timezone', o.timezone, 'leadTimeDays', o.lead_time_days)
		FROM outlets o WHERE o.id = $1`,
	// The assigned price group, receipt template and layout are logged where they are assigned.
	ignore: []string{"outlets.id", "outlets.created_at", "outlets.erp_slug", "outlets.erp_code", "outlets.setup_pending",
		"outlets.price_group_id", "outlets.receipt_template_id", "outlets.pos_layout_id"},
})

// Warehouse: a warehouse's own data. Its stock has its own history.
var Warehouse = byID("warehouses", Kind{
	Type: "warehouse",
	snapshot: `SELECT w.name, jsonb_build_object(
		'name', w.name, 'code', w.code, 'address', w.address, 'phone', w.phone, 'logoUrl', w.logo_url,
		'isActive', w.is_active)
		FROM warehouses w WHERE w.id = $1`,
	ignore: []string{"warehouses.id", "warehouses.created_at", "warehouses.erp_slug"},
})

// ReceiptTemplate: a receipt template. Its content is logged as changed, not block by block.
var ReceiptTemplate = byID("receipt_templates", Kind{
	Type: "receipt_template",
	snapshot: `SELECT t.name, jsonb_build_object('name', t.name, 'isDefault', t.is_default,
		'paperWidth', t.paper_width, 'content', left(md5(t.blocks::text), 8))
		FROM receipt_templates t WHERE t.id = $1`,
	ignore: []string{"receipt_templates.id", "receipt_templates.version", "receipt_templates.created_at",
		"receipt_templates.updated_at", "receipt_templates.updated_by"},
})

// PosLayout: a cashier layout.
var PosLayout = byID("pos_layouts", Kind{
	Type: "pos_layout",
	snapshot: `SELECT l.name, jsonb_build_object('name', l.name, 'isDefault', l.is_default,
		'content', left(md5(l.config::text), 8))
		FROM pos_layouts l WHERE l.id = $1`,
	ignore: []string{"pos_layouts.id", "pos_layouts.version", "pos_layouts.created_at", "pos_layouts.updated_at",
		"pos_layouts.updated_by"},
})

// ReceiptTemplateOutlets: which template each outlet uses. The writer holds an advisory lock. Only
// assigned outlets are read, by id, so an empty side of a change means the default, and no name of a
// template can read as the default. An outlet created meanwhile has no assignment and stays out.
var ReceiptTemplateOutlets = Kind{
	Type: "receipt_template", action: "assigned", single: true,
	snapshot: `SELECT '', jsonb_build_object('outlet', (SELECT jsonb_object_agg(o.id::text, o.receipt_template_id::text)
		FROM outlets o WHERE o.receipt_template_id IS NOT NULL))`,
}

// PosLayoutOutlets: which layout each outlet uses, read like ReceiptTemplateOutlets.
var PosLayoutOutlets = Kind{
	Type: "pos_layout", action: "assigned", single: true,
	snapshot: `SELECT '', jsonb_build_object('outlet', (SELECT jsonb_object_agg(o.id::text, o.pos_layout_id::text)
		FROM outlets o WHERE o.pos_layout_id IS NOT NULL))`,
}

// OtaPilot: the outlet whose tablets get a new release first. Releases name their person themselves.
var OtaPilot = Kind{
	Type: "settings", action: "updated", single: true,
	snapshot: `SELECT '', jsonb_build_object('pilotOutlet', pilot_outlet_id::text) FROM ota_settings WHERE id = 1`,
	ignore:   []string{"ota_settings.id", "ota_settings.updated_at", "ota_settings.updated_by"},
}

// Columns lists the tables the log follows and, of each, the columns a snapshot reads. Every other
// column of these tables is named in the ignore list of a Kind.
var Columns = map[string][]string{
	"users":                   {"display_name", "email", "role", "outlet_id", "all_outlets"},
	"user_permissions":        {"permission"},
	"user_outlets":            {"outlet_id"},
	"custom_roles":            {"name"},
	"custom_role_permissions": {"permission"},
	"products": {"name", "brand", "category_id", "description", "sellable", "is_active", "is_featured",
		"is_favourite"},
	"product_variants":     {"size", "price", "sku", "barcode", "is_active"},
	"outlet_variant_price": {"outlet_id", "variant_size", "price"},
	"outlet_variant_stock": {"outlet_id", "variant_size", "available"},
	"bundle_prices":        {"group_id", "line", "size", "price"},
	"price_groups":         {"name"},
	"promotions": {"name", "description", "type", "value", "min_purchase", "applicable_product_ids",
		"applicable_variant_keys", "applicable_variant_sizes", "outlet_ids", "combinable", "combinable_with",
		"active_from_hour", "active_to_hour", "active_days", "is_active", "start_date", "end_date", "code_only",
		"auto_apply", "bxgy_config", "tiered_config", "bundle_config", "bundle_discount_config", "spin_wheel_config"},
	"discount_codes": {"code", "promotion_id", "type", "value", "min_purchase", "usage_limit", "is_active",
		"start_date", "end_date", "combinable", "per_customer_limit", "customer_id"},
	"app_settings": {"tax_enabled", "tax_rate", "rounding_enabled", "rounding_type", "rounding_amount",
		"rounding_direction", "rounding_apply_to_tax", "auto_open_shift", "allow_negative_stock", "payment_methods",
		"receipt", "receive_approver_roles", "documents_logo_url", "documents_brand_name", "documents_address_lines",
		"documents_phone", "documents_npwp", "recipes_enabled", "split_tender_enabled", "void_window_days",
		"login_history_days", "dead_stock_days", "lead_time_days", "cover_days", "safety_days",
		"inventory_approval_required", "wa_receipt_template", "receipt_page"},
	"loyalty_settings": {"enabled", "tier_enabled", "points_per_thousand", "redemption_rate"},
	"loyalty_conditions": {"name", "type", "trigger", "reward_type", "reward_value", "reward_product_ids",
		"campaign_start_date", "campaign_end_date", "active_days", "applicable_product_ids", "minimum_spend",
		"is_active"},
	"outlets": {"name", "code", "address", "phone", "logo_url", "is_active", "timezone", "lead_time_days",
		"price_group_id", "receipt_template_id", "pos_layout_id"},
	"warehouses":        {"name", "code", "address", "phone", "logo_url", "is_active"},
	"receipt_templates": {"name", "is_default", "paper_width", "blocks"},
	"pos_layouts":       {"name", "is_default", "config"},
	"ota_settings":      {"pilot_outlet_id"},
}

// Ignored is the columns this kind leaves out on purpose, as "table.column".
func (k Kind) Ignored() []string { return k.ignore }

// Snapshot is the statement that reads the kind's fields.
func (k Kind) Snapshot() string { return k.snapshot }

// Kinds lists every kind.
func Kinds() []Kind {
	return []Kind{User, Role, Product, OutletPrice, BundlePrice, PriceGroup, Promotion, Code, Settings, Loyalty,
		LoyaltyCondition, Outlet, Warehouse, ReceiptTemplate, PosLayout, ReceiptTemplateOutlets, PosLayoutOutlets, OtaPilot}
}
