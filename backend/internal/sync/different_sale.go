package sync

// A sale sent under the key (or order uuid) of another stored sale. The tablet's sale is paid, so it
// is never refused or parked: the item is answered duplicate, as a resend is, and head office gets an
// entry in Tinjauan Sinkron that holds what was sent.

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"math"
	"strconv"
	"strings"
	"time"

	"github.com/mandalika/pos-backend/internal/apperr"
	"github.com/mandalika/pos-backend/internal/service"
	"github.com/mandalika/pos-backend/internal/syncreview"
	"github.com/mandalika/pos-backend/internal/write"
)

// saleFingerprintOf describes a synced sale the way the sale path does.
func saleFingerprintOf(p orderPayload) (string, error) {
	in := p.createInput(Caller{}, "", "", nil, false)
	in.ReplacesOrderID = p.ReplacesOrderID
	return service.SaleFingerprint(in)
}

// orderFingerprint is saleFingerprintOf for a raw payload. One that cannot be read is not the stored sale.
func orderFingerprint(payload json.RawMessage) string {
	var p orderPayload
	if json.Unmarshal(payload, &p) == nil {
		if fp, err := saleFingerprintOf(p); err == nil {
			return fp
		}
	}
	return "unparseable-payload"
}

// keepDifferentSale writes the head-office entry and only then answers duplicate. Without the entry
// the item is retried: the sale stays on the tablet.
func (e *Engine) keepDifferentSale(ctx context.Context, c Caller, it BatchItem, r ItemResult,
	conflict *service.SaleKeyConflict, fail func(error) ItemResult,
) ItemResult {
	env := decodeEnvelope(it)
	at := env.CapturedAt
	if at.IsZero() {
		var p struct {
			ClientCreatedAt time.Time `json:"clientCreatedAt"`
		}
		if json.Unmarshal(it.Payload, &p) != nil || p.ClientCreatedAt.IsZero() {
			p.ClientCreatedAt = e.now()
		}
		at = p.ClientCreatedAt
	}
	record := e.RecordDifferentSale
	if record == nil {
		record = e.recordDifferentSale
	}
	d := write.DifferentSale{
		// Its own key: the label and the automatic closing look for the item's key.
		Key: it.IdempotencyKey + ":" + conflict.Variant(), OutletID: captureOutlet(c, it), OrderID: conflict.OrderID,
		UserID: c.UserID, OwnerUserID: env.UserID, Payload: ReviewPayload(it.Payload), CapturedAt: at,
	}
	if err := record(ctx, d); err != nil {
		// Never the raw error: a data or constraint error would park the sale.
		slog.Error("sale with other contents not recorded", "idempotencyKey", it.IdempotencyKey, "orderId", conflict.OrderID, "err", err)
		return fail(apperr.New(apperr.Internal, internalMessage))
	}
	slog.Warn("sale key reused with other contents", "idempotencyKey", it.IdempotencyKey, "orderId", conflict.OrderID, "outletId", d.OutletID)
	r.Status, r.OrderID, r.keptSale = "duplicate", conflict.OrderID, true
	return r
}

func (e *Engine) recordDifferentSale(ctx context.Context, d write.DifferentSale) error {
	reason, err := service.DifferentSaleReason(ctx, e.Pool, d.OrderID)
	if err != nil {
		return err
	}
	d.Reason = reason
	return e.Write.RecordDifferentSale(ctx, d)
}

// closableKeys is the keys of a batch whose open review entries may close: the stored items, without
// any sale that was sent with other contents.
func closableKeys(results []ItemResult) []string {
	kept := map[string]bool{}
	for _, r := range results {
		if r.keptSale {
			kept[r.IdempotencyKey] = true
		}
	}
	keys := make([]string, 0, len(results))
	for _, r := range results {
		if r.Status != "error" && !kept[r.IdempotencyKey] {
			keys = append(keys, r.IdempotencyKey)
		}
	}
	return keys
}

// comparedSaleFields is what a sale's fingerprint reads, plus what names it to head office.
var comparedSaleFields = []string{
	"orderUuid", "replacesOrderId", "orderNumber", "clientCreatedAt", "customerId", "customerName", "items",
	"tenders", "paymentMethod", "amountPaid", "discountType", "discountValue", "surchargeValue", "surchargeType",
	"promotionId", "promotionIds", "discountCode", "discountCodes", "pointsRedeemed", "quotedTotal",
}

// ReviewPayload is a sale as stored on a review entry. A large one first loses the printed
// receipt, then everything but what was compared, so that head office still reads the contents.
func ReviewPayload(raw json.RawMessage) []byte {
	if len(raw) > write.MaxReviewPayloadBytes {
		var m map[string]json.RawMessage
		if json.Unmarshal(raw, &m) == nil {
			delete(m, "receiptSnapshot")
			b, err := json.Marshal(m)
			if err == nil && len(b) > write.MaxReviewPayloadBytes {
				kept := map[string]json.RawMessage{}
				for _, k := range comparedSaleFields {
					if v, ok := m[k]; ok {
						kept[k] = v
					}
				}
				b, err = json.Marshal(kept)
			}
			if err == nil {
				raw = bytes.TrimSpace(b)
			}
		}
	}
	return write.SanitizeReviewPayload(raw)
}

// SameSale is write.SameSale: whether the stored sale is the one the payload holds. A payload without
// a readable sale is not. A stored sale without a fingerprint is the same with the same order uuid and
// total.
func SameSale(payload []byte, s syncreview.StoredSale) bool {
	p, ok := readSale(payload)
	if !ok {
		return false
	}
	sent, err := saleFingerprintOf(p)
	if err != nil {
		return false
	}
	if service.SaleComparable(s.Fingerprint) {
		return service.SaleRepeats(s.Fingerprint, sent)
	}
	return p.OrderUUID != "" && strings.EqualFold(p.OrderUUID, s.OrderUUID) && p.QuotedTotal != nil &&
		totalCents(*p.QuotedTotal) == s.TotalCents
}

// ListedSale is read.ListedSale: what head office reads about an entry whose key has a stored sale.
// onServer says that sale is the entry's, otherVersion that it is not. One of the two is always true: a
// known key is never shown as nothing stored, which would invite entering the sale again. A described
// sale that cannot be compared with the entry counts as another version, an older sale as the entry's
// unless its order uuid or total says otherwise.
func ListedSale(payload []byte, s syncreview.StoredSale) (onServer, otherVersion bool) {
	if SameSale(payload, s) {
		return true, false
	}
	if service.SaleComparable(s.Fingerprint) {
		return false, true
	}
	p, ok := readSale(payload)
	other := ok && (p.OrderUUID != "" && !strings.EqualFold(p.OrderUUID, s.OrderUUID) ||
		p.QuotedTotal != nil && totalCents(*p.QuotedTotal) != s.TotalCents)
	return !other, other
}

// readSale is the sale an entry's payload holds; a cut or unreadable payload holds none.
func readSale(payload []byte) (orderPayload, bool) {
	var p orderPayload
	ok := json.Unmarshal(payload, &p) == nil && len(p.Items) > 0
	return p, ok
}

func totalCents(v float64) string { return strconv.FormatFloat(math.Round(v*100), 'f', 0, 64) }
