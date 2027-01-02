package service

import (
	"encoding/json"
	"math"
	"strings"
	"testing"
)

const (
	fpOrder   = "0b8f4e2a-1111-4c2b-9a9e-000000000001"
	fpReplace = "0b8f4e2a-1111-4c2b-9a9e-000000000002"
	fpPromo   = "0b8f4e2a-1111-4c2b-9a9e-000000000003"
	fpCond    = "0b8f4e2a-1111-4c2b-9a9e-000000000004"
)

// fingerprintInput is a sale that uses every compared field. Two lines are equal on purpose, and
// two bundles hold different pieces.
func fingerprintInput() CreateOrderInput {
	quoted := 150000.0
	line := OrderItem{ProductID: "p1", VariantSize: "30ml", Price: 50000, Quantity: 1}
	gift := OrderItem{ProductID: "p2", VariantSize: "5ml", Price: 0, Quantity: 1, IsReward: true, RewardPromotionID: fpPromo, RewardConditionID: fpCond}
	piece := func(id, role string, group int) OrderItem {
		return OrderItem{ProductID: id, VariantSize: "x", Price: 1000, Quantity: 1, BundleGroup: group, BundleRole: role, BundlePrice: 90000}
	}
	return CreateOrderInput{
		OrderUUID: fpOrder, ReplacesOrderID: fpReplace,
		Items:      []OrderItem{line, line, gift, piece("l1", "large", 1), piece("a1", "atomizer", 1), piece("l2", "large", 2), piece("a2", "atomizer", 2)},
		Tenders:    json.RawMessage(`[{"method":"cash","amount":100000},{"method":"qris","amount":50000}]`),
		ManualKind: DiscountPercentage, ManualValue: 10, Surcharge: 1000, SurchargeKind: DiscountFixed,
		PromotionIDs: []string{fpPromo}, DiscountCodes: []string{"HEMAT", "BARU"},
		PointsRedeemed: 5, QuotedTotal: &quoted,
	}
}

func fingerprintOf(t *testing.T, in CreateOrderInput) string {
	t.Helper()
	fp, err := SaleFingerprint(in)
	if err != nil {
		t.Fatalf("fingerprint: %v", err)
	}
	return fp
}

func TestSaleFingerprintSameSale(t *testing.T) {
	base := fingerprintOf(t, fingerprintInput())
	later := pickSaleTime(nil, nil)
	total := 150000.00
	cases := map[string]func(*CreateOrderInput){
		"other line order":      func(in *CreateOrderInput) { in.Items[0], in.Items[2] = in.Items[2], in.Items[0] },
		"pieces in other order": func(in *CreateOrderInput) { in.Items[3], in.Items[4] = in.Items[4], in.Items[3] },
		"other bundle numbers": func(in *CreateOrderInput) {
			for i := range in.Items {
				if in.Items[i].BundleGroup > 0 {
					in.Items[i].BundleGroup = 9 - in.Items[i].BundleGroup
				}
			}
		},
		"total written 150000.00": func(in *CreateOrderInput) { in.QuotedTotal = &total },
		"upper case uuids": func(in *CreateOrderInput) {
			in.OrderUUID, in.ReplacesOrderID = strings.ToUpper(fpOrder), strings.ToUpper(fpReplace)
			in.Items[2].RewardPromotionID, in.Items[2].RewardConditionID = strings.ToUpper(fpPromo), strings.ToUpper(fpCond)
			in.PromotionIDs = []string{strings.ToUpper(fpPromo)}
		},
		"payment method spelling": func(in *CreateOrderInput) {
			in.Tenders = json.RawMessage(`[{"method":" QRIS ","amount":50000.00},{"method":"Cash","amount":100000,"reference":"r-1"}]`)
		},
		"single promo field":       func(in *CreateOrderInput) { in.PromotionIDs, in.PromotionID = nil, fpPromo },
		"codes in other order":     func(in *CreateOrderInput) { in.DiscountCodes = []string{"BARU", "HEMAT", "BARU"} },
		"number":                   func(in *CreateOrderInput) { in.OrderNumber = "BSD-A0002" },
		"client time":              func(in *CreateOrderInput) { in.ClientCreated = &later },
		"receipt":                  func(in *CreateOrderInput) { in.ReceiptSnapshot = json.RawMessage(`{"n":2}`) },
		"subtotal":                 func(in *CreateOrderInput) { in.Items[0].Subtotal = 50001 },
		"shift":                    func(in *CreateOrderInput) { in.ShiftID, in.PendingShiftOpenKey = "s", "k" },
		"device":                   func(in *CreateOrderInput) { in.DeviceID, in.IdempotencyKey = "d", "d:1" },
		"outlet":                   func(in *CreateOrderInput) { in.OutletID, in.Offline = "o", true },
		"cashier":                  func(in *CreateOrderInput) { in.CashierID, in.CashierName = "c", "n" },
		"customer":                 func(in *CreateOrderInput) { in.CustomerID, in.CustomerName = "c", "n" },
		"salesperson":              func(in *CreateOrderInput) { in.SalesmanID, in.SalesmanName = "s", "n" },
		"notes":                    func(in *CreateOrderInput) { in.Notes = "catatan" },
		"product name":             func(in *CreateOrderInput) { in.Items[0].ProductName = "Lain" },
		"discount label":           func(in *CreateOrderInput) { in.DiscountLabel, in.DiscountBreakdown = "x", []byte(`[]`) },
		"refund group":             func(in *CreateOrderInput) { in.Items[0].SentRefundGroup = "g1" },
		"bundle basis, isBundle":   func(in *CreateOrderInput) { in.Items[3].BundleBasisPrice, in.Items[0].IsBundle = 5, true },
		"legacy payment with list": func(in *CreateOrderInput) { in.PaymentMethod, in.AmountPaid = "card", 1 },
		"server evaluation time": func(in *CreateOrderInput) {
			in.EvalTime, in.ServerSaleTime, in.PriceTime, in.ClockSkew = &later, &later, &later, true
		},
	}
	for name, change := range cases {
		in := fingerprintInput()
		change(&in)
		if got := fingerprintOf(t, in); got != base {
			t.Errorf("%s: %q differs from %q", name, got, base)
		}
	}

	// The old single payment is one line, and a zero discount or surcharge is none.
	single := fingerprintInput()
	single.Tenders, single.PaymentMethod, single.AmountPaid = nil, "Cash", 150000
	line := fingerprintInput()
	line.Tenders = json.RawMessage(`[{"method":"cash","amount":150000}]`)
	if fingerprintOf(t, single) != fingerprintOf(t, line) {
		t.Error("the single payment and one payment line differ")
	}
	none, zero := fingerprintInput(), fingerprintInput()
	none.ManualKind, none.ManualValue, none.Surcharge, none.SurchargeKind = "", 0, 0, ""
	zero.ManualKind, zero.ManualValue, zero.Surcharge, zero.SurchargeKind = DiscountPercentage, 0, 0, DiscountFixed
	if fingerprintOf(t, none) != fingerprintOf(t, zero) {
		t.Error("a zero discount differs from no discount")
	}
	empty, absent := fingerprintInput(), fingerprintInput()
	empty.PromotionIDs, empty.DiscountCodes, empty.PromotionID = []string{}, []string{}, ""
	absent.PromotionIDs, absent.DiscountCodes = nil, nil
	if fingerprintOf(t, empty) != fingerprintOf(t, absent) {
		t.Error("an empty list differs from an absent one")
	}
}

func TestSaleFingerprintOtherSale(t *testing.T) {
	base := fingerprintOf(t, fingerprintInput())
	cases := map[string]func(*CreateOrderInput){
		"order uuid":                  func(in *CreateOrderInput) { in.OrderUUID = fpCond },
		"replaced order":              func(in *CreateOrderInput) { in.ReplacesOrderID = "" },
		"product":                     func(in *CreateOrderInput) { in.Items[0].ProductID = "p9" },
		"size":                        func(in *CreateOrderInput) { in.Items[0].VariantSize = "50ml" },
		"price":                       func(in *CreateOrderInput) { in.Items[0].Price = 50000.01 },
		"quantity":                    func(in *CreateOrderInput) { in.Items[0].Quantity = 2 },
		"one of two equal lines gone": func(in *CreateOrderInput) { in.Items = in.Items[1:] },
		"gift flag":                   func(in *CreateOrderInput) { in.Items[2].IsReward = false },
		"gift promo":                  func(in *CreateOrderInput) { in.Items[2].RewardPromotionID = "" },
		"gift condition":              func(in *CreateOrderInput) { in.Items[2].RewardConditionID = "" },
		"pieces swapped between bundles": func(in *CreateOrderInput) {
			in.Items[4].BundleGroup, in.Items[6].BundleGroup = 2, 1
		},
		"piece out of its bundle": func(in *CreateOrderInput) { in.Items[4].BundleGroup = 0 },
		"piece role":              func(in *CreateOrderInput) { in.Items[4].BundleRole = "vial" },
		"bundle price":            func(in *CreateOrderInput) { in.Items[4].BundlePrice = 90001 },
		"payment method": func(in *CreateOrderInput) {
			in.Tenders = json.RawMessage(`[{"method":"cash","amount":100000},{"method":"card","amount":50000}]`)
		},
		"payment amount": func(in *CreateOrderInput) {
			in.Tenders = json.RawMessage(`[{"method":"cash","amount":100001},{"method":"qris","amount":50000}]`)
		},
		"unreadable payments": func(in *CreateOrderInput) { in.Tenders = json.RawMessage(`[]`) },
		"discount kind":       func(in *CreateOrderInput) { in.ManualKind = DiscountFixed },
		"discount value":      func(in *CreateOrderInput) { in.ManualValue = 11 },
		"surcharge kind":      func(in *CreateOrderInput) { in.SurchargeKind = DiscountPercentage },
		"surcharge value":     func(in *CreateOrderInput) { in.Surcharge = 1001 },
		"promotion":           func(in *CreateOrderInput) { in.PromotionIDs = []string{fpCond} },
		"one more code":       func(in *CreateOrderInput) { in.DiscountCodes = append(in.DiscountCodes, "LAGI") },
		"code spelling":       func(in *CreateOrderInput) { in.DiscountCodes = []string{"hemat", "BARU"} },
		"points":              func(in *CreateOrderInput) { in.PointsRedeemed = 6 },
		"total": func(in *CreateOrderInput) {
			v := 165000.0
			in.QuotedTotal = &v
		},
	}
	for name, change := range cases {
		in := fingerprintInput()
		change(&in)
		if got := fingerprintOf(t, in); SaleRepeats(base, got) {
			t.Errorf("%s: taken for the same sale (%q)", name, got)
		}
	}
}

func TestSaleRepeatsTotalAndOldRows(t *testing.T) {
	with := fingerprintOf(t, fingerprintInput())
	in := fingerprintInput()
	in.QuotedTotal = nil
	without := fingerprintOf(t, in)
	if !SaleRepeats(with, without) || !SaleRepeats(without, with) {
		t.Errorf("a missing total must match any: %q %q", with, without)
	}
	for _, stored := range []string{"", "2:" + strings.Repeat("a", 64) + ":1", "broken", "1:abc:1"} {
		if SaleComparable(stored) || !SaleRepeats(stored, with) {
			t.Errorf("stored %q holds nothing to compare", stored)
		}
	}
	if !SaleRepeats(with, "") {
		t.Error("a sale that could not be described must not raise a conflict")
	}
	if SaleRepeats(with, "unparseable-payload") {
		t.Error("an unreadable payload is not the stored sale")
	}
}

// The stored form must not change without a new version: rows of the old form would otherwise
// raise conflicts on a repeated send.
func TestSaleFingerprintStoredForm(t *testing.T) {
	quoted := 100000.0
	in := CreateOrderInput{OrderUUID: fpOrder, PaymentMethod: "cash", AmountPaid: 100000, QuotedTotal: &quoted,
		Items: []OrderItem{{ProductID: "p1", VariantSize: "30ml", Price: 100000, Quantity: 1}}}
	if got, want := fingerprintOf(t, in), "1:f972ea241daec44ceaaea0b89b0f3d5291d29475b18ae941260667f738887939:10000000"; got != want {
		t.Errorf("stored form changed: %q, want %q", got, want)
	}
}

func TestSaleFingerprintNeverFails(t *testing.T) {
	in := fingerprintInput()
	nan := math.NaN()
	in.Items[0].Price, in.ManualValue, in.Surcharge, in.QuotedTotal = math.NaN(), math.Inf(1), math.Inf(-1), &nan
	in.Tenders = json.RawMessage(`{`)
	if fp := fingerprintOf(t, in); !SaleComparable(fp) {
		t.Errorf("wrong numbers must still be described: %q", fp)
	}
}
