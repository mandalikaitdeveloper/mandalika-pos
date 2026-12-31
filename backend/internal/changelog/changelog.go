// Package changelog writes Riwayat Perubahan: who changed which user, right, price, promotion,
// discount code, outlet or setting, with the old and the new value. Every row is written in the
// transaction of the change itself, so a change whose row cannot be written does not happen.
//
// A row holds only the fields its Kind reads from the database: no password, no PIN, no hash and no
// personal data of a customer. A save that changes nothing writes no row.
package changelog

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// RetentionMonths is how long a row is kept.
const RetentionMonths = 24

const (
	maxChanges    = 300 // differences stored per row; change_count keeps the real number
	maxValueRunes = 1000
)

// Change is one field, or one key of a field, with its values before and after. Nil = empty.
type Change struct {
	Field string   `json:"field"`
	Key   *string  `json:"key"`
	Old   []string `json:"old"`
	New   []string `json:"new"`
}

// Entry is a row for something that is no before-and-after of a Kind, such as a password reset.
type Entry struct {
	Source                        string // "" = "user" with an actor in ctx, else "system"
	Type, Action, EntityID, Label string
	Changes                       []Change
	Count                         int // 0 = len(Changes)
}

// Tracker holds a record as it was before a change, until Done compares it with what is there then.
type Tracker struct {
	kind      Kind
	id        string
	actorName *string // read by Begin, so someone who deletes their own account is still named
	label     string
	before    values   // nil = the record did not exist
	lost      []Change // what goes with a deleted record, from Lost
}

// Begin locks the record the way its update does and reads it. Call it before the first write.
// A record that does not exist is no error.
func Begin(ctx context.Context, tx pgx.Tx, k Kind, id string) (*Tracker, error) {
	return begin(ctx, tx, k, id, k.lock)
}

// BeginDelete is Begin with the stronger lock the DELETE takes.
func BeginDelete(ctx context.Context, tx pgx.Tx, k Kind, id string) (*Tracker, error) {
	return begin(ctx, tx, k, id, k.lockDelete)
}

func begin(ctx context.Context, tx pgx.Tx, k Kind, id, lock string) (*Tracker, error) {
	t := &Tracker{kind: k, id: id}
	// The lock is its own statement: one that waited would still read child rows from before the wait.
	if lock != "" {
		var args []any
		if !k.single {
			args = []any{id}
		}
		if _, err := tx.Exec(ctx, lock, args...); err != nil {
			return nil, fmt.Errorf("change log: lock %s: %w", k.Type, err)
		}
	}
	var err error
	if t.label, t.before, err = read(ctx, tx, k, id); err != nil {
		return nil, err
	}
	if actor := ActorFrom(ctx); actor != "" {
		var name string
		err := tx.QueryRow(ctx, `SELECT display_name FROM users WHERE id=$1`, actor).Scan(&name)
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, fmt.Errorf("change log: actor: %w", err)
		}
		t.actorName = &name
	}
	return t, nil
}

// read returns the record's current values; nil values when it does not exist.
func read(ctx context.Context, tx pgx.Tx, k Kind, id string) (string, values, error) {
	args := k.args()
	if !k.single {
		args = append([]any{id}, args...)
	}
	var label string
	var raw []byte
	err := tx.QueryRow(ctx, k.snapshot, args...).Scan(&label, &raw)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil, nil
	}
	if err != nil {
		return "", nil, fmt.Errorf("change log: read %s: %w", k.Type, err)
	}
	v, err := flatten(raw)
	return label, v, err
}

// Lost notes how many rows of another table go with the record that is being deleted, so its row says
// so without listing them. Zero is left out.
func (t *Tracker) Lost(field string, n int) {
	if n > 0 {
		t.lost = append(t.lost, Change{Field: field, Old: []string{strconv.Itoa(n)}})
	}
}

// Done writes the row for what changed since Begin; nothing changed, no row.
func (t *Tracker) Done(ctx context.Context, tx pgx.Tx) error {
	label, after, err := read(ctx, tx, t.kind, t.id)
	if err != nil {
		return err
	}
	action := "updated"
	switch {
	case t.before == nil && after == nil:
		return nil
	case t.before == nil:
		action = "created"
	case after == nil:
		action, label = "deleted", t.label
	}
	if t.kind.action != "" {
		action = t.kind.action
	}
	changes, total := diff(t.before, after)
	// First, so the limit of stored differences never drops them.
	changes, total = append(slices.Clip(t.lost), changes...), total+len(t.lost)
	if total == 0 {
		return nil
	}
	if err := resolveNames(ctx, tx, changes); err != nil {
		return err
	}
	source, actor := sourceOf(ctx, "")
	return insert(ctx, tx, source, actor, t.actorName,
		Entry{Type: t.kind.Type, Action: action, EntityID: t.id, Label: label, Changes: changes, Count: total})
}

// Created writes the row for a record that was just inserted.
func Created(ctx context.Context, tx pgx.Tx, k Kind, id string) error {
	return (&Tracker{kind: k, id: id}).Done(ctx, tx)
}

// Fields returns the record's current values as the "new" side of a row.
func Fields(ctx context.Context, tx pgx.Tx, k Kind, id string) (string, []Change, error) {
	label, now, err := read(ctx, tx, k, id)
	if err != nil {
		return "", nil, err
	}
	changes, _ := diff(nil, now)
	return label, changes, resolveNames(ctx, tx, changes)
}

// Event writes one row as given.
func Event(ctx context.Context, tx pgx.Tx, e Entry) error {
	source, actor := sourceOf(ctx, e.Source)
	return insert(ctx, tx, source, actor, nil, e)
}

// sourceOf says where a change comes from and who made it.
func sourceOf(ctx context.Context, explicit string) (source, actor string) {
	actor = ActorFrom(ctx)
	switch {
	case explicit != "":
		return explicit, actor
	case actor != "":
		return "user", actor
	}
	return "system", actor
}

// insert writes the row. A nil actorName is looked up now.
func insert(ctx context.Context, tx pgx.Tx, source, actor string, actorName *string, e Entry) error {
	count := e.Count
	if count == 0 {
		count = len(e.Changes)
	}
	changes := e.Changes[:min(len(e.Changes), maxChanges)]
	if changes == nil {
		changes = []Change{}
	}
	raw, err := json.Marshal(changes)
	if err != nil {
		return fmt.Errorf("change log: %w", err)
	}
	var actorID, entityID any
	if actor != "" {
		actorID = actor
	}
	if e.EntityID != "" {
		entityID = e.EntityID
	}
	if _, err := tx.Exec(ctx, `
		INSERT INTO change_log (source, actor_id, actor_name, entity_type, action, entity_id, entity_label, change_count, changes)
		VALUES ($1, $2::uuid, COALESCE($3::text, (SELECT display_name FROM users WHERE id=$2::uuid), ''),
		        $4, $5, $6::uuid, $7, $8, $9::jsonb)`,
		source, actorID, actorName, e.Type, e.Action, entityID, cut(e.Label), count, raw); err != nil {
		return fmt.Errorf("change log: write %s: %w", e.Type, err)
	}
	return nil
}

// resolveNames replaces ids with the names they have now, so a row stays readable after the record
// is gone. Customers are deliberately not looked up.
func resolveNames(ctx context.Context, tx pgx.Tx, changes []Change) error {
	ids := idsIn(changes)
	if len(ids) == 0 {
		return nil
	}
	rows, err := tx.Query(ctx, `
		SELECT id::text, name FROM products WHERE id = ANY($1::uuid[])
		UNION ALL SELECT id::text, name || COALESCE(' (' || NULLIF(code,'') || ')', '') FROM outlets WHERE id = ANY($1::uuid[])
		UNION ALL SELECT id::text, name FROM promotions WHERE id = ANY($1::uuid[])
		UNION ALL SELECT id::text, name FROM categories WHERE id = ANY($1::uuid[])
		UNION ALL SELECT id::text, name FROM price_groups WHERE id = ANY($1::uuid[])
		UNION ALL SELECT id::text, name FROM receipt_templates WHERE id = ANY($1::uuid[])
		UNION ALL SELECT id::text, name FROM pos_layouts WHERE id = ANY($1::uuid[])`, ids)
	if err != nil {
		return fmt.Errorf("change log: names: %w", err)
	}
	names := map[string]string{}
	var id, name string
	if _, err := pgx.ForEachRow(rows, []any{&id, &name}, func() error {
		names[id] = name
		return nil
	}); err != nil {
		return fmt.Errorf("change log: names: %w", err)
	}
	rename(changes, names)
	return nil
}

// ForgetCustomers empties the rows of every discount code that is, or was, assigned to one of these
// customers: the code text can name the person. Call it in the transaction that deletes them.
func ForgetCustomers(ctx context.Context, tx pgx.Tx, ids []string) error {
	_, err := forgetCodes(ctx, tx, ids)
	return err
}

// ForgetDeletedCustomers is ForgetCustomers for every customer already deleted, and returns how many
// rows it emptied. A server without this log can delete a customer while old and new run together, or
// after a rollback; run at start, this catches up.
func ForgetDeletedCustomers(ctx context.Context, pool *pgxpool.Pool) (n int64, err error) {
	err = pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error {
		var ids []string
		if err := tx.QueryRow(ctx, `SELECT COALESCE(array_agg(id::text), '{}') FROM customers
			WHERE deleted_at IS NOT NULL`).Scan(&ids); err != nil {
			return fmt.Errorf("change log: deleted customers: %w", err)
		}
		n, err = forgetCodes(ctx, tx, ids)
		return err
	})
	return n, err
}

// forgetCodes empties every row of the codes of these customers, also the rows written before the
// code was theirs. A row already empty is left alone.
func forgetCodes(ctx context.Context, tx pgx.Tx, ids []string) (int64, error) {
	ct, err := tx.Exec(ctx, `
		UPDATE change_log SET entity_label = '', changes = '[]'::jsonb, change_count = 0
		 WHERE entity_type = 'discount_code' AND (entity_label <> '' OR changes <> '[]'::jsonb) AND entity_id IN (
		   SELECT id FROM discount_codes WHERE customer_id = ANY($1::uuid[])
		   UNION
		   SELECT l.entity_id FROM change_log l, jsonb_array_elements(l.changes) c
		    WHERE l.entity_type = 'discount_code' AND c->>'field' = 'customerId'
		      AND ((c->'old') ?| $1::text[] OR (c->'new') ?| $1::text[]))`, ids)
	if err != nil {
		return 0, fmt.Errorf("change log: forget customers: %w", err)
	}
	return ct.RowsAffected(), nil
}

// Purge removes at most limit rows older than RetentionMonths, the oldest first.
func Purge(ctx context.Context, pool *pgxpool.Pool, limit int) (int64, error) {
	ct, err := pool.Exec(ctx, `
		DELETE FROM change_log WHERE id IN (
		  SELECT id FROM change_log WHERE occurred_at < now() - make_interval(months => $2)
		   ORDER BY occurred_at LIMIT $1)`, limit, RetentionMonths)
	if err != nil {
		return 0, fmt.Errorf("purge change log: %w", err)
	}
	return ct.RowsAffected(), nil
}
