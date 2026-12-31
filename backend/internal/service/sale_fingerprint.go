package service

// What a sale contained, kept with its idempotency key (migration 0134), so that a repeated send
// can be told from another sale under the same key or order uuid.

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
)

// saleFingerprintVersion changes with any change of the rule below: a stored value of another
// version is not compared.
const saleFingerprintVersion = "1"

// comparedSale holds the fields that make a sale. Every number is text, so any input can be
// marshalled. Fields that change between two sends of the same sale (number, time, shift, printed
// receipt) are left out, as are texts and the fields derived from these.
type comparedSale struct {
	OrderUUID  string          `json:"orderUuid,omitempty"`
	Replaces   string          `json:"replaces,omitempty"`
	Lines      []string        `json:"lines,omitempty"`
	Bundles    [][]string      `json:"bundles,omitempty"`
	Payments   []string        `json:"payments,omitempty"`
	Discount   *comparedAmount `json:"discount,omitempty"`
	Surcharge  *comparedAmount `json:"surcharge,omitempty"`
	Promotions []string        `json:"promotions,omitempty"`
	Codes      []string        `json:"codes,omitempty"`
	Points     string          `json:"points,omitempty"`
}

type comparedAmount struct {
	Kind  string `json:"kind,omitempty"`
	Value string `json:"value,omitempty"`
}

type comparedLine struct {
	Product     string `json:"product,omitempty"`
	Size        string `json:"size,omitempty"`
	Price       string `json:"price,omitempty"`
	Quantity    string `json:"quantity,omitempty"`
	Gift        bool   `json:"gift,omitempty"`
	Promotion   string `json:"promotion,omitempty"`
	Condition   string `json:"condition,omitempty"`
	Role        string `json:"role,omitempty"`
	BundlePrice string `json:"bundlePrice,omitempty"`
}

// SaleFingerprint is "<version>:<sha256 of the contents>:<quoted total in cents, or ->".
func SaleFingerprint(in CreateOrderInput) (string, error) {
	promoIDs, codes := appliedSelections(in)
	ids := make([]string, len(promoIDs))
	for i, id := range promoIDs {
		ids[i] = comparedID(id)
	}
	sale := comparedSale{
		OrderUUID: comparedID(in.OrderUUID), Replaces: comparedID(in.ReplacesOrderID),
		Payments:   comparedPayments(in),
		Discount:   comparedValue(in.ManualKind, in.ManualValue),
		Surcharge:  comparedValue(in.SurchargeKind, in.Surcharge),
		Promotions: comparedSet(ids), Codes: comparedSet(codes),
	}
	if in.PointsRedeemed != 0 {
		sale.Points = strconv.Itoa(in.PointsRedeemed)
	}
	// Bundle pieces stay together, whatever number their group has.
	groups := map[int][]string{}
	for _, it := range in.Items {
		line := comparedLine{
			Product: comparedID(it.ProductID), Size: it.VariantSize,
			Price: comparedCents(it.Price), Quantity: strconv.Itoa(it.Quantity),
			Gift: it.IsReward, Promotion: comparedID(it.RewardPromotionID), Condition: comparedID(it.RewardConditionID),
			Role: it.BundleRole,
		}
		if it.BundlePrice != 0 {
			line.BundlePrice = comparedCents(it.BundlePrice)
		}
		b, err := json.Marshal(line)
		if err != nil {
			return "", fmt.Errorf("sale fingerprint: %w", err)
		}
		if it.BundleGroup == 0 {
			sale.Lines = append(sale.Lines, string(b))
		} else {
			groups[it.BundleGroup] = append(groups[it.BundleGroup], string(b))
		}
	}
	slices.Sort(sale.Lines)
	for _, pieces := range groups {
		slices.Sort(pieces)
		sale.Bundles = append(sale.Bundles, pieces)
	}
	slices.SortFunc(sale.Bundles, slices.Compare[[]string])
	payload, err := json.Marshal(sale)
	if err != nil {
		return "", fmt.Errorf("sale fingerprint: %w", err)
	}
	hash, err := RequestFingerprint("sale", payload)
	if err != nil {
		return "", err
	}
	total := "-"
	if in.QuotedTotal != nil {
		total = comparedCents(*in.QuotedTotal)
	}
	return saleFingerprintVersion + ":" + hash + ":" + total, nil
}

// comparedID is the canonical form of a uuid, any other text as sent.
func comparedID(s string) string {
	if id, err := uuid.Parse(s); err == nil {
		return id.String()
	}
	return s
}

func comparedCents(v float64) string {
	return strconv.FormatFloat(math.Round(v*100), 'f', 0, 64)
}

func comparedValue(kind DiscountKind, value float64) *comparedAmount {
	if value == 0 {
		return nil
	}
	return &comparedAmount{Kind: string(kind), Value: comparedCents(value)}
}

func comparedSet(values []string) []string {
	out := slices.Clone(values)
	slices.Sort(out)
	return slices.Compact(out)
}

// comparedPayments reads the payment lines the way settleSale does: the single payment of an old
// client is one line.
func comparedPayments(in CreateOrderInput) []string {
	lines, present, err := parseTenders(in.Tenders)
	if err != nil {
		return []string{"invalid:" + string(in.Tenders)}
	}
	if !present {
		lines = []TenderLine{{Method: in.PaymentMethod, Amount: in.AmountPaid}}
	}
	out := make([]string, len(lines))
	for i, l := range lines {
		out[i] = strings.ToLower(strings.TrimSpace(l.Method)) + "=" + comparedCents(l.Amount)
	}
	slices.Sort(out)
	return out
}

// SaleComparable reports whether stored can be compared: three parts of the current version.
func SaleComparable(stored string) bool {
	parts := strings.Split(stored, ":")
	return len(parts) == 3 && parts[0] == saleFingerprintVersion && len(parts[1]) == sha256.Size*2 && parts[2] != ""
}

// SaleRepeats reports whether sent is the stored sale. It is true when there is nothing to compare:
// no comparable stored value (an older sale), or a sent sale that could not be described.
func SaleRepeats(stored, sent string) bool {
	if !SaleComparable(stored) || sent == "" {
		return true
	}
	if !SaleComparable(sent) {
		return false
	}
	s, n := strings.Split(stored, ":"), strings.Split(sent, ":")
	return s[1] == n[1] && (s[2] == n[2] || s[2] == "-" || n[2] == "-")
}

// SaleKeyConflict says that the key or order uuid names a stored sale with other contents. Nothing
// was stored.
type SaleKeyConflict struct{ OrderID, Sent string }

func (e *SaleKeyConflict) Error() string { return ErrReceiptKeyConflict.Error() }
func (e *SaleKeyConflict) Unwrap() error { return ErrReceiptKeyConflict }

// Variant tells two different contents under one key apart, for the review entry's key.
func (e *SaleKeyConflict) Variant() string {
	sum := sha256.Sum256([]byte(e.Sent))
	return hex.EncodeToString(sum[:])[:12]
}

// sentFingerprint is SaleFingerprint for the sale path: a fingerprint never stops a sale, so a
// failure is logged and stored as "not known".
func sentFingerprint(in CreateOrderInput) string {
	fp, err := SaleFingerprint(in)
	if err != nil {
		slog.Error("sale fingerprint failed", "idempotencyKey", in.IdempotencyKey, "err", err)
		return ""
	}
	return fp
}

// answerStoredSale returns the stored sale's id, or *SaleKeyConflict when the sent sale is another
// one: other contents, or (on the direct route) another outlet.
func answerStoredSale(in CreateOrderInput, sent, orderID, stored, outletID string) (string, error) {
	otherOutlet := !in.Offline && SaleComparable(stored) && outletID != "" && !strings.EqualFold(outletID, in.OutletID)
	if !SaleRepeats(stored, sent) || otherOutlet {
		return "", &SaleKeyConflict{OrderID: orderID, Sent: sent}
	}
	return orderID, nil
}

// storedSale returns the sale stored under the key of in, or *SaleKeyConflict when it is another one.
func storedSale(ctx context.Context, q rowQueryRower, in CreateOrderInput, sent string) (id string, found bool, err error) {
	var orderID, stored, outletID string
	err = q.QueryRow(ctx,
		`SELECT p.order_id::text, COALESCE(p.sale_fingerprint,''), COALESCE(o.outlet_id::text,'')
		   FROM processed_keys p LEFT JOIN orders o ON o.id = p.order_id WHERE p.idempotency_key=$1`, in.IdempotencyKey).
		Scan(&orderID, &stored, &outletID)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("idempotency check: %w", err)
	}
	id, err = answerStoredSale(in, sent, orderID, stored, outletID)
	return id, err == nil, err
}
