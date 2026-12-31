package write

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/mandalika/pos-backend/internal/redact"
	"github.com/mandalika/pos-backend/internal/syncreview"
)

// SyncReviewReport is one parked tablet item from POST /sync/review-items,
// already validated and redacted by the handler.
type SyncReviewReport struct {
	Key              string
	OpType           string
	ReviewCode       string
	ReviewReason     string
	LastError        string
	OwnerUserID      string // "" = unknown
	CapturedOutletID string // "" = unknown
	Payload          []byte // JSON object
	ClientCreatedAt  time.Time
}

// SameSale says whether the sale stored under a key is the one an entry's payload holds.
type SameSale func(payload []byte, stored StoredSale) bool

// MaxReviewPayloadBytes caps the stored payload of a review entry.
const MaxReviewPayloadBytes = 64 << 10

// DifferentSale is a sale a tablet sent under the key of another stored sale.
type DifferentSale struct {
	// Key is the review entry's own key, never the item's: the automatic closing must not match it.
	Key, OutletID, OrderID, UserID, OwnerUserID, Reason string
	Payload                                             []byte
	CapturedAt                                          time.Time
}

// RecordDifferentSale stores the head-office entry of a sale that was not recorded because its key
// already names a sale with other contents. A resend adds nothing, and a closed entry stays closed.
func (r *Repo) RecordDifferentSale(ctx context.Context, d DifferentSale) error {
	var owner any // an item without an envelope has no owner
	if id, err := uuid.Parse(d.OwnerUserID); err == nil {
		owner = id.String() // the column does not take every form the parser does
	}
	_, err := r.Pool.Exec(ctx, `
		INSERT INTO sync_review_items (idempotency_key, outlet_id, captured_outlet_id, op_type, review_code,
		  review_reason, owner_user_id, payload, client_created_at, reported_by)
		VALUES ($1,$2,$2,'order','key_conflict',$3,$4,$5::jsonb,$6,$7)
		ON CONFLICT (idempotency_key) DO NOTHING`,
		d.Key, d.OutletID, d.Reason, owner, string(d.Payload), d.CapturedAt, d.UserID)
	return err
}

// StoredSale is what the server holds under the key of a reported sale.
type StoredSale struct{ Fingerprint, OrderUUID, TotalCents string }

// SyncReviewResolution is head office's decision on one item.
type SyncReviewResolution struct {
	Key            string    `json:"idempotencyKey"`
	ResolvedAt     time.Time `json:"resolvedAt"`
	ResolvedByName string    `json:"resolvedByName"`
	Note           string    `json:"note"`
}

const resolutionSelect = `
	SELECT s.idempotency_key, s.resolved_at, COALESCE(u.display_name, ''), s.resolution_note
	FROM sync_review_items s LEFT JOIN users u ON u.id = s.resolved_by`

// syncReviewAppliedNote is the note of an entry the server closed because its item arrived after all.
const syncReviewAppliedNote = "Sudah masuk ke server lewat kirim ulang."

// closeAppliedSQL closes the open entries among keys $1 whose item is on the server, in the name of user $2. A report passes
// its outlet as $4 and touches its own entries only; a batch passes an empty one, and the probe's outlet condition alone applies.
// key_conflict is left to a person: the key is known, but the parked contents differ from what was
// stored. IS DISTINCT FROM keeps entries without a code (parked by attempt counting) included.
const closeAppliedSQL = `
	UPDATE sync_review_items s
	   SET resolved_at = now(), resolved_by = $2::uuid, resolution_note = $3
	 WHERE s.idempotency_key = ANY($1) AND s.resolved_at IS NULL
	   AND ($4::text = '' OR s.outlet_id::text = $4::text)
	   AND s.review_code IS DISTINCT FROM 'key_conflict'
	   AND ` + syncreview.AppliedSQL

// closeAppliedSyncReviews closes the entries among keys whose own stored item is on the server, after a report and
// after a batch alike.
func closeAppliedSyncReviews(ctx context.Context, db interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}, keys []string, userID, outletID string, same SameSale) error {
	closable, err := closableEntries(ctx, db, outletID, keys, same)
	if err != nil || len(closable) == 0 {
		return err
	}
	_, err = db.Exec(ctx, closeAppliedSQL, closable, userID, syncReviewAppliedNote, outletID)
	return err
}

// CloseAppliedSyncReviews closes the review entries of items a batch of userID just stored.
func (r *Repo) CloseAppliedSyncReviews(ctx context.Context, keys []string, userID string, same SameSale) error {
	if len(keys) == 0 || userID == "" {
		return nil
	}
	return closeAppliedSyncReviews(ctx, r.Pool, keys, userID, "", same)
}

// closableEntries is the keys among keys whose open entry may close by itself. It reads the entry as stored, never
// what was sent: a later report changes neither its kind nor its payload. A sale's entry closes only when the sale
// stored under its key is the one the entry holds. An empty outletID reads the entries of every outlet.
func closableEntries(ctx context.Context, db interface {
	Query(context.Context, string, ...any) (pgx.Rows, error)
}, outletID string, keys []string, same SameSale) ([]string, error) {
	rows, err := db.Query(ctx, `
		SELECT s.idempotency_key, s.op_type, s.payload::text, o.id IS NOT NULL, COALESCE(p.sale_fingerprint,''),
		  COALESCE(o.order_uuid::text,''), COALESCE(round(o.total*100)::bigint::text,'')
		  FROM sync_review_items s
		  LEFT JOIN processed_keys p ON s.op_type = 'order' AND p.idempotency_key = s.idempotency_key
		  LEFT JOIN orders o ON o.id = p.order_id
		 WHERE s.idempotency_key = ANY($1) AND ($2::text = '' OR s.outlet_id::text = $2::text) AND s.resolved_at IS NULL`,
		keys, outletID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var closable []string
	for rows.Next() {
		var key, opType, payload string
		var stored bool
		var sale StoredSale
		if err := rows.Scan(&key, &opType, &payload, &stored, &sale.Fingerprint, &sale.OrderUUID, &sale.TotalCents); err != nil {
			return nil, err
		}
		// A sale stored only after this read is not closed: the next send or check-in looks again.
		if opType != "order" || (stored && same != nil && same([]byte(payload), sale)) {
			closable = append(closable, key)
		}
	}
	return closable, rows.Err()
}

// UpsertSyncReviewReports stores a check-in for outletID and returns the keys of
// this request that are resolved: by head office, or closed here because the item
// is already on the server. A key stored under another outlet is left untouched
// and never returned. Re-reporting never reopens, and never takes back a
// key_conflict: a resend clears the code on the tablet, while the two versions of
// the item still differ.
func (r *Repo) UpsertSyncReviewReports(ctx context.Context, outletID, reporterID string, items []SyncReviewReport, same SameSale) ([]SyncReviewResolution, error) {
	tx, err := r.Pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	keys := make([]string, 0, len(items))
	for _, it := range items {
		if _, err := tx.Exec(ctx, `
			INSERT INTO sync_review_items (idempotency_key, outlet_id, captured_outlet_id, op_type,
			  review_code, review_reason, last_error, owner_user_id, payload, client_created_at, reported_by)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11)
			ON CONFLICT (idempotency_key) DO UPDATE SET
			  last_reported_at = now(),
			  review_code = CASE WHEN sync_review_items.review_code = 'key_conflict'
			    THEN sync_review_items.review_code ELSE EXCLUDED.review_code END,
			  review_reason = CASE WHEN sync_review_items.review_code = 'key_conflict'
			    THEN sync_review_items.review_reason ELSE EXCLUDED.review_reason END,
			  last_error = EXCLUDED.last_error
			WHERE sync_review_items.outlet_id = EXCLUDED.outlet_id`,
			it.Key, outletID, elNullUUID(it.CapturedOutletID), it.OpType,
			elNullStr(it.ReviewCode), elNullStr(it.ReviewReason), elNullStr(it.LastError),
			elNullUUID(it.OwnerUserID), string(it.Payload), it.ClientCreatedAt, reporterID,
		); err != nil {
			return nil, err
		}
		keys = append(keys, it.Key)
	}
	// A report can arrive after the item itself was stored.
	if err := closeAppliedSyncReviews(ctx, tx, keys, reporterID, outletID, same); err != nil {
		return nil, err
	}
	rows, err := tx.Query(ctx, resolutionSelect+`
		WHERE s.idempotency_key = ANY($1) AND s.outlet_id = $2 AND s.resolved_at IS NOT NULL
		ORDER BY s.idempotency_key`, keys, outletID)
	if err != nil {
		return nil, err
	}
	out := []SyncReviewResolution{}
	for rows.Next() {
		var x SyncReviewResolution
		if err := rows.Scan(&x.Key, &x.ResolvedAt, &x.ResolvedByName, &x.Note); err != nil {
			rows.Close()
			return nil, err
		}
		out = append(out, x)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, tx.Commit(ctx)
}

// ResolveSyncReviewItem marks one item handled. Resolving twice keeps and
// returns the first resolution. Unknown key → ErrNotFound.
func (r *Repo) ResolveSyncReviewItem(ctx context.Context, key, userID, note string) (SyncReviewResolution, error) {
	if _, err := r.Pool.Exec(ctx, `
		UPDATE sync_review_items SET resolved_at = now(), resolved_by = $2, resolution_note = $3
		WHERE idempotency_key = $1 AND resolved_at IS NULL`, key, userID, note); err != nil {
		return SyncReviewResolution{}, err
	}
	var x SyncReviewResolution
	err := r.Pool.QueryRow(ctx, resolutionSelect+`
		WHERE s.idempotency_key = $1 AND s.resolved_at IS NOT NULL`, key).
		Scan(&x.Key, &x.ResolvedAt, &x.ResolvedByName, &x.Note)
	if errors.Is(err, pgx.ErrNoRows) {
		return SyncReviewResolution{}, ErrNotFound
	}
	return x, err
}

var invalidPayload = []byte(`{"_invalid":true}`)

// SanitizeReviewPayload returns a JSON object safe for jsonb: size-capped,
// top-level pin removed and credentials redacted at any depth (backstop; the
// tablet already strips them; customer data is kept so head office can resolve
// the item). The payload is decoded and re-encoded so lone UTF-16 surrogate
// escapes become U+FFFD (jsonb rejects them) and NUL is removed from every key
// and string value.
func SanitizeReviewPayload(raw json.RawMessage) []byte {
	if len(raw) > MaxReviewPayloadBytes {
		b, _ := json.Marshal(map[string]any{"_truncated": true, "bytes": len(raw)})
		return b
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return invalidPayload
	}
	m, ok := v.(map[string]any)
	if !ok {
		return invalidPayload
	}
	delete(m, "pin")
	b, err := json.Marshal(redact.Value(m, redact.Secrets))
	if err != nil {
		return invalidPayload
	}
	return b
}
