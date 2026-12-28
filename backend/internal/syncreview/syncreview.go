// Package syncreview holds the one SQL fragment that answers "is the item of this review entry on the server". It
// lives in its own tiny leaf package because the head-office list (package read) and the automatic closing of an
// entry (package write) both need it.
package syncreview

// AppliedSQL is true when the server already holds the effect of the sync_review_items row aliased s. It is the same
// probe as sync/attribute.go Applied: orders dedupe via processed_keys, transfer receives via
// transfers.received_idempotency_key, the A11 keyed types via operation_receipts. Missing one would hide "Sudah masuk
// ke server" and invite a manual re-entry (double sale / double stock move).
const AppliedSQL = `(EXISTS (SELECT 1 FROM operation_receipts rc WHERE rc.idempotency_key = s.idempotency_key)
   OR EXISTS (SELECT 1 FROM processed_keys pk WHERE pk.idempotency_key = s.idempotency_key)
   OR EXISTS (SELECT 1 FROM transfers tr WHERE tr.received_idempotency_key = s.idempotency_key))`
