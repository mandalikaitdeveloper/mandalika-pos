-- 0137: prices that ended, the mark of each sale line, and the check of a marked sale by a second person.
-- price_history: one row per price that ended, written by triggers. outlet_id NULL = the general price.
-- price NULL = the outlet had no price of its own (written for a new outlet price, and for a rename to a name
-- that a variant had before). No foreign keys: rows outlive the product.
-- order_items.mark_reason: what this line is marked for (comma-joined). gift_list_price: the list price of a
-- marked gift. old_price_until: the line was sold at an earlier list price that was valid until then.
-- orders.marks_*: who checked the price and gift marks, when and why. NULL = not known or not checked. Additive.
SET LOCAL lock_timeout = '5s';

CREATE TABLE price_history (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_id   uuid NOT NULL,
  variant_size text NOT NULL,
  variant_id   uuid,
  outlet_id    uuid,
  price        numeric(14,2),
  valid_until  timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((variant_id IS NULL) <> (outlet_id IS NULL)),
  CHECK (price IS NOT NULL OR outlet_id IS NOT NULL)
);
CREATE INDEX idx_price_history_item ON price_history (product_id, variant_size, valid_until);

CREATE FUNCTION keep_variant_price() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO price_history (product_id, variant_size, variant_id, price)
  VALUES (OLD.product_id, OLD.size, OLD.id, OLD.price);
  RETURN NULL;
END $$;
CREATE TRIGGER trg_variant_price_changed AFTER UPDATE OF price, size ON product_variants FOR EACH ROW
  WHEN (OLD.price IS DISTINCT FROM NEW.price OR OLD.size IS DISTINCT FROM NEW.size)
  EXECUTE FUNCTION keep_variant_price();
CREATE TRIGGER trg_variant_price_removed AFTER DELETE ON product_variants
  FOR EACH ROW EXECUTE FUNCTION keep_variant_price();

CREATE FUNCTION keep_outlet_price() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    INSERT INTO price_history (product_id, variant_size, outlet_id, price)
    VALUES (OLD.product_id, OLD.variant_size, OLD.outlet_id, OLD.price);
  END IF;
  -- A name that no variant had before has no earlier time to speak of: the outlet's price also counts for a
  -- sale that names it from before the rename.
  IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD.variant_size IS DISTINCT FROM NEW.variant_size AND EXISTS (
      SELECT 1 FROM price_history h
       WHERE h.product_id = NEW.product_id AND h.variant_size = NEW.variant_size AND h.outlet_id IS NULL)) THEN
    INSERT INTO price_history (product_id, variant_size, outlet_id, price)
    VALUES (NEW.product_id, NEW.variant_size, NEW.outlet_id, NULL);
  END IF;
  RETURN NULL;
END $$;
CREATE TRIGGER trg_outlet_price_set AFTER INSERT OR DELETE ON outlet_variant_price
  FOR EACH ROW EXECUTE FUNCTION keep_outlet_price();
CREATE TRIGGER trg_outlet_price_changed AFTER UPDATE OF price, variant_size ON outlet_variant_price FOR EACH ROW
  WHEN (OLD.price IS DISTINCT FROM NEW.price OR OLD.variant_size IS DISTINCT FROM NEW.variant_size)
  EXECUTE FUNCTION keep_outlet_price();

-- orders before order_items, the order in which a sale writes them: the other way round can deadlock with a sale.
ALTER TABLE orders ADD COLUMN marks_checked_at timestamptz, ADD COLUMN marks_checked_by uuid,
  ADD COLUMN marks_checked_by_name text, ADD COLUMN marks_check_note text,
  ADD CONSTRAINT orders_marks_check CHECK (marks_checked_at IS NULL
    OR (marks_checked_by IS NOT NULL AND btrim(COALESCE(marks_check_note, '')) <> ''));
ALTER TABLE order_items ADD COLUMN mark_reason text, ADD COLUMN gift_list_price numeric(14,2),
  ADD COLUMN old_price_until timestamptz;

CREATE INDEX idx_orders_marks_open ON orders (outlet_id, created_at DESC)
  WHERE (price_warning_reason IS NOT NULL OR gift_warning_reason IS NOT NULL)
    AND marks_checked_at IS NULL AND status <> 'cancelled';
CREATE INDEX idx_orders_marked ON orders (outlet_id, created_at DESC)
  WHERE price_warning_reason IS NOT NULL OR gift_warning_reason IS NOT NULL;

CREATE FUNCTION forbid_marks_check_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'the check of a marked sale cannot be changed';
END $$;
CREATE TRIGGER trg_orders_marks_check_final
  BEFORE UPDATE OF marks_checked_at, marks_checked_by, marks_checked_by_name, marks_check_note,
                   price_warning_reason, gift_warning_reason ON orders
  FOR EACH ROW WHEN (OLD.marks_checked_at IS NOT NULL) EXECUTE FUNCTION forbid_marks_check_change();
