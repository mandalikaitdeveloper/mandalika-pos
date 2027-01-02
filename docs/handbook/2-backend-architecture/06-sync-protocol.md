# 6. Sync protocol, server side

In short: a tablet keeps reference data as a read-only snapshot and every write as an outbox item. It asks
`GET /sync/version` whether the snapshot is stale, pulls a full snapshot when it is, and flushes the outbox with
`POST /sync/batch`. The server processes items one by one, strictly in order, each idempotent, and answers every item
with `ok`, `duplicate` or `error` plus a machine-readable code. The client side (outbox, journal, retry) is [Part 3, chapter 3](../3-frontend-ui-ux/03-state-sync-offline.md);
this chapter is what the server promises.

Do not confuse two "envelopes". The HTTP response wrapper `{data, error, meta}` is chapter 3.5. The sync item
**envelope** below is the capture-time identity the POS stamps on each outbox item (audit finding A04).

### The life of a sale

```mermaid
flowchart TD
    A["Cashier completes the sale on the POS"] --> B["engine.enqueue stores the item durably in the local journal, with its envelope"]
    B --> C["Flush right after enqueue and on every 12 s tick: POST /sync/batch, slices of 25 items, in order"]
    C --> D["Server checks each item: offline cap, envelope identity, replay of a key that already landed"]
    D -->|"key already landed"| E["Answer duplicate, nothing moves"]
    D -->|"refused"| F["Answer error with a code, non-retryable items go to review"]
    D -->|"accepted"| G["One transaction: order row, processed_keys, tenders, points, stock movements through the ledger, erp_outbox row"]
    G --> H["Answer ok with orderId and stockSeq, tablet marks the item acked"]
    G --> J["Relay job every 2 min: claim due rows, build and freeze the payload, POST stock-documents"]
    J --> K["ERP answers applied or replayed, the row becomes delivered or replayed"]
```

Figure 1: one sale from the tablet to the ERP. The ERP queue row is written in the same transaction as the sale, so a
POS write never waits on the ERP.

## 6.1 Endpoints

| Endpoint | Purpose |
|---|---|
| `GET /api/v1/sync/version` | Returns the outlet's content `version`, a `dataManifest`, the stock counter `stockSeq`, and a signed online-contact token when the request carries a `deviceId`. Also touches the device record, with the app version and the unsent data the tablet reports. |
| `GET /api/v1/sync/pull` | Returns the full reference snapshot for the active outlet. |
| `POST /api/v1/sync/batch` | Flushes outbox items. Up to 200 items and 8 MiB per request (413 above). Current clients send chunks of 25. |
| `POST /api/v1/sync/review-items` | A tablet reports items it gave up on, so head office can review them. |
| `POST /api/v1/pos/devices/register` | Registers an install and returns its receipt-number device code. |
| `GET /api/v1/sync/inbound-transfers`, `/outlet-transfers` | Transfer data the POS needs at receive time. |
| `GET /api/v1/sync/customers/lookup`, `/customers/{id}/profile` | Customer lookup and profile sheet (rate limited per user). |
| `POST /api/v1/sync/loyalty-preview` | Online loyalty preview. `replacesOrderId` names the sale a correction replaces, so that what it took does not count against the replacement. |
| `POST /api/v1/sync/point-holds` | Confirms and reserves the loyalty points one sale uuid is about to use (`points` 0 releases; `releaseOrderUuid` frees the cart's earlier uuid). Refusals are `held: false` with `reason` `not_enough` (with `available`), `rate_changed`, `loyalty_off` or `customer_unavailable`. Rate limited per IP. |
| `GET /api/v1/sync/receive-approvers`, `POST /sync/transfer-receive-approvals` | Transfer-receive step-up (A08). |

## 6.2 Version and pull

- The tablet adds `queueCount` (items still to be sent, parked ones excluded; 0 is sent too) and, above 0,
  `queueAgeSec` (how long the oldest has waited, on the tablet's own clock). It sends `queueCount=unknown` when its
  stored queue could not be read and nothing else waits; the saved report is then cleared. Other invalid values are
  ignored and the poll is never refused. When a send empties a queue that was reported, the tablet polls once more.
- The server writes the device row at most every 5 minutes per instance, and at once when the version or the queue
  state (unknown, empty, some, older than 1 hour) changes. A change of the count alone waits. The limit is kept per
  instance, so with several instances a value can be up to 5 minutes old.
- The **content version** lives in `content_versions` (one row per outlet). Every Backoffice write to reference data
  bumps it (chapter 4.5). Version and the stock counter are read in one statement so a caller never sees a version
  from one moment and a counter from another.
- `GET /sync/pull` returns one `PullBundle`: version, stock counter, outlet code, name, time zone, address and phone,
  the resolved receipt template and POS layout, the outlet's giveaway, products with stock, categories, bundles and
  the derived bundle catalog, customers, promotions, discount codes, loyalty settings and conditions, app settings,
  the slim list of users who may work at the outlet, the outlet's sales staff, and receive approvers.
- The pull also carries `deletedCustomerIds`: the ids (never names) of customers deleted in the last 90 days,
  from `customer_deletions`. The tablet forgets them in its customer memory and held orders
  (`apps/pos/src/cashier/forgetDeletedCustomers.ts`). The selected customer, the open cart, a split payment in
  progress and the queue are left alone. No field means no signal (an older server), and an older tablet ignores it.
- The pull is a **full snapshot, not a delta** (the package comment says "delta", the code sends everything).
  Sending the whole snapshot keeps the swap atomic and conflict-free: the POS is read-only on reference data.
- In `Pull`, the version read must stay the first query. The stock counter has to be read before the products so the
  bundle's stock is at least as new as its `stockSeq`. Do not add a cache between the two reads.
- A failed read fails the whole pull, so the tablet keeps its last good snapshot instead of swapping in a partial one.
- `stockSeq` lets tablets notice stock changes made elsewhere (another tablet's sale, a Backoffice receipt) and pull
  again. `SYNC_STOCK_SEQ=off` removes it from every answer and tablets fall back to periodic pulls.

## 6.3 Batch items

`BatchItem` has `type`, `idempotencyKey`, `payload` and an optional `envelope`. The server handles eight types:

| Type | Effect |
|---|---|
| `order` | Creates a sale (or a replacement sale when the payload says it replaces another). Writes stock through the ledger and records tenders, points and ERP queue rows. |
| `refund` | Whole or per-line refund. Needs the refund permission of the authenticated caller, never taken from the payload. |
| `void` | Cancels a sale ("Batalkan Transaksi"). Own-shift voids and any-sale voids are separate permissions. |
| `shift_open` / `shift_close` | Opens or closes the outlet's shift. A `shift_close` with `drawerMethods` (a list of method ids, also an empty one) says `closingCash` is the whole drawer as counted; its first id carries the cash entry of `countedByMethod`, which keeps the meaning "cash sales as counted": count - opening cash - cash in + cash out - refunds that left no drawer. The server calculates that entry and the expected amount again from its own figures when the item arrives. Without the list, only the sales are compared, and no shape of the field refuses a closing. The closer is the person named in the envelope (`shifts.closed_by`, `closed_by_name`, migration 0139). An item without an envelope closes the shift with the closer not known (NULL); this ends when `SYNC_LEGACY_ENVELOPE_UNTIL` is set and has passed. |
| `cash_flow` | Cash in or out of the drawer: amount above 0, type `in` or `out` (also the old `expense` and `withdrawal`). Accepted on a closed shift and without one; a bad amount or type goes to review. |
| `customer_create` | Creates a customer captured at the tablet. |
| `transfer_receive` | Receives an inbound transfer, with the approval grant bound to the receipt. |

Items are processed **strictly in order, one at a time**. A failed item does not abort the batch; the tablet retries
it at the next flush.

### Result of each item

| `status` | Meaning |
|---|---|
| `ok` | Applied. May carry `orderId`, `stockWarning`, `refundState` (`full` or `partial`), `replacementOrderId`, `stockSeq`, a created transfer. A `transfer_receive` whose difference waits for approval is `ok` with `waitingApproval` and no transfer: no stock moved yet. |
| `duplicate` | The key already landed. Nothing moved. No counter value is returned. |
| `error` | Refused or failed. Always has `code` and `retryable`. |

| `code` | Retryable | Meaning |
|---|---|---|
| `rejected` | no | A business rule refused it, or the data was invalid. Goes to review. |
| `forbidden` | no | Permission, approver or scope. |
| `not_found` | no | A referenced record does not exist. |
| `conflict` | no | Invalid state transition. |
| `competing_receipt` | no | A transfer was already completed by a different receive, or another count of it waits for approval. |
| `key_conflict` | no | The idempotency key was reused for another operation. A paid sale is not answered with it (6.4). |
| `actor_mismatch` | no | The envelope does not match the caller (A04). |
| `offline_expired` | no | Captured more than 12 hours after the tablet's last online contact (A05). |
| `busy` | yes | A lock conflict or the work budget ran out. Nothing applied. |
| `internal` | yes | Anything unclassified. Retried, never sent to review: a server bug fixed by a deploy must heal itself. |

Classification rules: only errors explicitly marked with `apperr` codes, and PostgreSQL data or integrity errors
(classes 22 and 23, except 23503), are non-retryable. 23503 (foreign key) is retryable because in an offline queue a
missing parent usually means "not synced yet". Deadlocks, serialization failures and lock timeouts are `busy`.
Client-facing messages for sanitised failures are generic Indonesian texts; the raw error goes to the server log.
A client that sees a missing or unknown `code` must behave as before the contract existed.

### Time budget and held items

- A batch has a work budget of 20 seconds, checked between items and capped so the response stays inside the 28 s
  request deadline. Items past the budget answer `busy` with no effect and run on the next flush. The first item
  always runs, so a batch always makes progress.
- A `shift_close` is **held** (answered `busy`) if an earlier item in the same batch failed retryably, so the close
  snapshot never misses a sale. A `shift_open` is held by the same rule (any earlier retryable
  failure in the batch), so a new shift is not refused as a second open shift while the old close waits. Sales and
  refunds are never held.

## 6.4 Idempotency

Several layers make a retried item produce one effect:

1. **Orders.** Unique `idempotency_key` and `order_uuid` on `orders`, plus `processed_keys` as the
   durable key ledger. A replay returns `duplicate`. The receipt number is a label and can repeat.
   The ledger also keeps a fingerprint of the sale's contents: goods, gifts, payments, discounts and the quoted total.
   Number, time, shift and printed receipt are not part of it, and a sale stored without one is not compared. A key or
   `orderUuid` sent with other contents is answered as follows:
   - `POST /orders`: 409, nothing stored. The same key from another outlet is refused too.
   - Sync batch: still `duplicate`, so the paid sale is never refused or parked, after the server wrote the differing
     sale to Tinjauan Sinkron (`key_conflict`, key `<item key>:<12 hex>`). If that write fails, the item is retried. A
     sender refused as `actor_mismatch` writes nothing and keeps the refusal.
   - A review entry closes by itself only when what it stores is the stored sale.
2. **Keyed writes** (refund, shift open and close, cash flow, customer create). `operation_receipts` stores the claim
   as the first statement of the transaction that applies the effect, with the outcome. A retry of a lost response
   replays the stored outcome. A failed operation rolls back its claim and is never recorded.
3. **Replay before refusal.** Before an item is refused (identity mismatch, offline cap, missing permission), the
   server probes whether the key already landed. If it did, the answer is `ok` or `duplicate`, never a refusal. A key
   that already committed stays accepted even if the cashier lost the permission since.
4. **Ledger documents.** Stock documents have a deterministic key; a unique `document_id` makes the ERP queue row
   and the ERP's own `Idempotency-Key` agree.
5. **Redis** is not asked about a sale's key: a key alone does not say what was sent.

## 6.5 Identity: the capture-time envelope (A04)

Each item carries `{v, outletId, userId, deviceId, capturedAt, shiftId, appVersion, ...}` stamped when the operation
happened. The server verifies it against the authenticated caller and the stored coverage before using it:

- The envelope's user must be the caller; another user's items are refused (`actor_mismatch`).
- The outlet must be one the caller may act on, taken from the stored coverage, never from the request header.
- The device id must match the idempotency-key prefix.
- A shift id is used only if that shift exists at the attributed outlet; otherwise the sale is stored shift-less and
  attached later when the sender's pending `shift_open` lands (`pending_shift_open_key`, migration 0098).
- An item with no envelope is a legacy item. Until `SYNC_LEGACY_ENVELOPE_UNTIL` is reached it is accepted with a
  warning; after that date it is refused with a "version too old" message. Its current value: private supplement (ask the SA).
  Like any item, it never enters another outlet's shift: a shift id of another outlet, or an unknown one, is stored as
  no shift.

A refused item has no effect and stores no receipt; the tablet shows it on its review screen and head office sees it
in `sync_review_items`.

## 6.6 Offline authority and the 12-hour cap (A05)

`GET /sync/version` hands the tablet a signed contact token (keyed from the access secret). Items of type `order`,
`refund`, `void` and `cash_flow` carry evidence of how long the tablet was offline: the signed contact, the device
clock at that contact, and the offline time it measured. If the evidence shows the item was captured more than 12
hours after the last online contact (with a 5-minute clock tolerance), the item is refused as `offline_expired` and
kept for review; it is never dropped. Shift open and close, customer create and transfer receive are exempt (a drawer
must always close; a refused customer would trap its order). Where the sale clock disagrees with the evidence, promotion
and loyalty are evaluated at a bounded time and the skew is logged.

## 6.7 Conflicts and consistency rules

- **Reference data:** server wins. The POS never edits products, prices or promotions.
- **Stock:** the server applies the sale even if stock goes negative, and records an exception for audit. It does not
  fail the sale. Stock counts apply the counted difference against a server-held baseline, so sales during a count
  survive. A sale, refund or void that arrives after a count it was made before is accepted as always and marks the
  line for a recount; its time comes from the envelope (capture time, contact and offline duration).
- **Totals:** the server prices the sale and applies promotions and points itself. The captured line and gift prices
  are kept: a price other than the price list, or a gift the server cannot confirm, only marks the sale (price and
  gift marks); it is never a reason to refuse it. A tablet sale is compared with the price list of the time of the
  sale when its signed contact and offline time prove that time, otherwise with today's prices, where an earlier price
  is marked as an older one (`price_history`, chapter 4). A replacement of a marked sale stays marked, and a second
  person closes a mark in the Backoffice. A birthday or anniversary gift is given once per customer and
  calendar year of the sale at its outlet: a second one is marked `gift_yearly_taken`. A cancelled or fully refunded
  sale frees it. The points a tablet sale used are never cut to the
  customer's balance; the server uses no more of them than its own total needs, and none when loyalty is off or the
  customer was deleted. With a hold for the sale's
  uuid and outlet that covers its points the point value of the hold applies, without one the sale is marked `points_unconfirmed` and
  today's value applies; points the balance does not cover become points debt (`points_debt`). A direct sale spends at
  most the balance minus the debt and minus what other sales hold. A correction may also spend its own restored points,
  and with locked amounts it values them as the replaced sale did. When the stored total differs from the total the tablet
  showed, the sale carries `quote_warning`. The tablet asks for the hold while the checkout is
  open (400 ms after a change of customer, number, point value or split payment, and again every 20 minutes), releases
  it when the points or the customer are taken off, and sends nothing for a correction or after the confirm tap
  (`apps/pos/src/hooks/usePointHold.ts`). For refunds, a difference between the
  tablet's claimed amount and the computed amount is flagged (`amount_warning`) and the amount of record is capped. The
  quote-versus-server rules for sales are audit finding A10 (status: private supplement, ask the SA).
- **Transfers:** a transfer receive is bound to its approval grant, outlet, requesting user and count fingerprint; a
  second different receive is `competing_receipt`.
- **Counters:** `outlet_stock_seq` rises once per committed stock transaction per outlet. A tablet that counts "one
  own sale equals one bump" can tell foreign stock changes and pull.
- **Refunds:** capped at what the order still has left; the tablet's claim is stored separately.

## 6.8 Rules for changing the sync contract

1. Additive only. Add optional fields; never rename or remove a field a shipped client reads.
2. A new item type or a new required payload key is two steps: ship the server that accepts it, then the client that
   writes it. If the old bundle's local views cannot tolerate the new item, it is APK-only.
3. A change to what a tablet persists (journal format, outbox item shape) must be readable by the previous bundle and
   by the APK's built-in bundle, because OTA bundles can be rolled back automatically. See RUNBOOK, "Journal
   rollback-compatibility rule", and Part 3.
4. Do not weaken a stock, sync or refund guard to make a test pass.
5. Server-side tests for sync live in `backend/internal/sync` and `backend/internal/handlers`; those that need a real
   database run in the PostgreSQL gate.
