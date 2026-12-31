// Package syncreview holds what the head-office list (package read) and the automatic closing of an entry (package
// write) share: the one SQL fragment that answers "is the item of this review entry on the server", and what the
// server holds of a sale. It is its own tiny leaf package because both need them.
package syncreview

// StoredSale is what the server holds under the key of a sale.
type StoredSale struct{ Fingerprint, OrderUUID, TotalCents string }

// entryOutlet is the outlet the parked item belongs to: where it was captured, else where it was reported from.
const entryOutlet = `COALESCE(s.captured_outlet_id, s.outlet_id)`

// AppliedSQL is true when the server already holds the effect of the sync_review_items row aliased s. It is the same
// probe as sync/attribute.go Applied, without the payload fingerprint: orders dedupe via processed_keys, transfer
// receives via the transfer's receive key or its receive request, the A11 keyed types via operation_receipts. The
// stored record must be of the entry's kind and outlet: the tablet drops a parked item whose entry is closed, so
// another item under the same key proves nothing. Missing a kind would hide "Sudah masuk ke server" and invite a
// manual re-entry (double sale / double stock move).
const AppliedSQL = `(EXISTS (SELECT 1 FROM operation_receipts rc
         WHERE rc.idempotency_key = s.idempotency_key AND rc.op_type = s.op_type
           AND rc.scope = ` + entryOutlet + `::text)
   OR (s.op_type = 'order' AND EXISTS (SELECT 1 FROM processed_keys pk JOIN orders po ON po.id = pk.order_id
         WHERE pk.idempotency_key = s.idempotency_key AND po.outlet_id = ` + entryOutlet + `))
   OR (s.op_type = 'transfer_receive' AND (
         EXISTS (SELECT 1 FROM transfers tr
           WHERE tr.received_idempotency_key = s.idempotency_key AND tr.dest_outlet_id = ` + entryOutlet + `)
         OR EXISTS (SELECT 1 FROM transfer_receive_requests q JOIN transfers tq ON tq.id = q.transfer_id
           WHERE q.idempotency_key = s.idempotency_key AND tq.dest_outlet_id = ` + entryOutlet + `))))`
