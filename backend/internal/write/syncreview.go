package write

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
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

func closeAppliedSyncReviews(ctx context.Context, db interface {
	Exec(context.Context, string, ...any) (pgconn.CommandTag, error)
}, keys []string, userID, outletID string) error {
	_, err := db.Exec(ctx, closeAppliedSQL, keys, userID, syncReviewAppliedNote, outletID)
	return err
}

// CloseAppliedSyncReviews closes the review entries of items a batch of userID just stored.
func (r *Repo) CloseAppliedSyncReviews(ctx context.Context, keys []string, userID string) error {
	if len(keys) == 0 || userID == "" {
		return nil
	}
	return closeAppliedSyncReviews(ctx, r.Pool, keys, userID, "")
}

// UpsertSyncReviewReports stores a check-in for outletID and returns the keys of
// this request that are resolved: by head office, or closed here because the item
// is already on the server. A key stored under another outlet is left untouched
// and never returned. Re-reporting never reopens, and never takes back a
// key_conflict: a resend clears the code on the tablet, while the two versions of
// the item still differ.
func (r *Repo) UpsertSyncReviewReports(ctx context.Context, outletID, reporterID string, items []SyncReviewReport) ([]SyncReviewResolution, error) {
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
	if err := closeAppliedSyncReviews(ctx, tx, keys, reporterID, outletID); err != nil {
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
