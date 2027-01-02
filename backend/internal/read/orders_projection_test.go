package read

import (
	"encoding/json"
	"strings"
	"testing"

	"github.com/mandalika/pos-backend/internal/api"
)

// F26: the order read projection carries when the tablet recorded the sale next to the
// server receive time, so no screen has to call created_at "the sale time".
func TestOrderProjectionCarriesClientCreatedAt(t *testing.T) {
	if !strings.Contains(orderObj, "'clientCreatedAt',o.client_created_at") {
		t.Fatal("orderObj must project o.client_created_at as clientCreatedAt")
	}
	if !strings.Contains(orderObj, "'createdAt',o.created_at") {
		t.Fatal("orderObj must keep createdAt (server receive time)")
	}
}

func TestOrderClientCreatedAtDecodesAndIsNullForOldRows(t *testing.T) {
	base := `{"id":"00000000-0000-4000-8000-000000000001","orderNumber":"A1","outletId":"00000000-0000-4000-8000-000000000002",` +
		`"cashierId":"c","cashierName":"C","items":[],"subtotal":1,"discountAmount":0,"taxAmount":0,"total":1,` +
		`"paymentMethod":"cash","amountPaid":1,"change":0,"status":"completed","createdAt":"2026-11-09T08:46:00Z"`
	var withClient, oldRow api.Order
	if err := json.Unmarshal([]byte(base+`,"clientCreatedAt":"2026-11-09T01:31:00Z"}`), &withClient); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(base+`,"clientCreatedAt":null}`), &oldRow); err != nil {
		t.Fatal(err)
	}
	got, err := withClient.ClientCreatedAt.Get()
	if err != nil || got.UTC().Format("2006-01-02T15:04:05Z") != "2026-11-09T01:31:00Z" {
		t.Fatalf("clientCreatedAt not decoded: %v %v", got, err)
	}
	if !oldRow.ClientCreatedAt.IsNull() {
		t.Fatal("a null client_created_at must decode as null")
	}
}

// The marks of a sale and the list price of a line are read, and absent on a sale without them.
func TestOrderSaleMarksDecodeAndAreAbsentWithoutThem(t *testing.T) {
	for _, field := range []string{"'priceWarningReason',o.price_warning_reason", "'giftWarningReason',o.gift_warning_reason", "'listPrice',it.list_price"} {
		if !strings.Contains(orderObj, field) {
			t.Errorf("orderObj must project %s", field)
		}
	}
	var marked, plain api.Order
	if err := json.Unmarshal([]byte(`{"priceWarningReason":"list_price_differs","giftWarningReason":"gift_no_reason","items":[{"listPrice":50000}]}`), &marked); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(`{"items":[{}]}`), &plain); err != nil {
		t.Fatal(err)
	}
	price, errPrice := marked.PriceWarningReason.Get()
	gift, errGift := marked.GiftWarningReason.Get()
	if errPrice != nil || errGift != nil || price != "list_price_differs" || gift != "gift_no_reason" || *marked.Items[0].ListPrice != 50000 {
		t.Errorf("marked = %q %q %v", price, gift, marked.Items[0].ListPrice)
	}
	if plain.PriceWarningReason.IsSpecified() || plain.GiftWarningReason.IsSpecified() || plain.Items[0].ListPrice != nil {
		t.Errorf("plain sale carries marks: %+v", plain)
	}
}

// The mark of a line and the check of a marked sale are read, and absent on a sale without them.
func TestOrderLineMarksAndCheckDecodeAndAreAbsentWithoutThem(t *testing.T) {
	for _, field := range []string{"'markReason',it.mark_reason", "'giftListPrice',it.gift_list_price", "'oldPriceUntil',it.old_price_until",
		"'markCheck',CASE WHEN o.marks_checked_at IS NOT NULL", "'checkedByName',o.marks_checked_by_name", "'note',o.marks_check_note"} {
		if !strings.Contains(orderObj, field) {
			t.Errorf("orderObj must project %s", field)
		}
	}
	var marked, plain api.Order
	if err := json.Unmarshal([]byte(`{"markCheck":{"checkedAt":"2027-01-02T03:04:05+07:00","checkedByName":"A","note":"n"},`+
		`"items":[{"markReason":"older_list_price","giftListPrice":40000,"oldPriceUntil":"2027-01-01T00:00:00+07:00"}]}`), &marked); err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal([]byte(`{"items":[{}]}`), &plain); err != nil {
		t.Fatal(err)
	}
	line := marked.Items[0]
	if marked.MarkCheck == nil || marked.MarkCheck.Note != "n" || *marked.MarkCheck.CheckedByName != "A" ||
		*line.MarkReason != "older_list_price" || *line.GiftListPrice != 40000 || line.OldPriceUntil == nil {
		t.Errorf("marked = %+v %+v", marked.MarkCheck, line)
	}
	if plain.MarkCheck != nil || plain.Items[0].MarkReason != nil || plain.Items[0].GiftListPrice != nil || plain.Items[0].OldPriceUntil != nil {
		t.Errorf("plain sale carries marks: %+v", plain)
	}
}

// A gift line names the promotion that gave it, and no line carries the tablet's gift flag.
func TestOrderItemDecodesThePromotionOfAGiftAndIsAbsentWithoutOne(t *testing.T) {
	if !strings.Contains(orderObj, "'rewardPromotionId',it.reward_promotion_id") {
		t.Error("orderObj must project it.reward_promotion_id as rewardPromotionId")
	}
	if strings.Contains(orderObj, "isReward") {
		t.Error("orderObj must not project isReward")
	}
	var o api.Order
	if err := json.Unmarshal([]byte(`{"items":[{"rewardPromotionId":"00000000-0000-4000-8000-000000000003"},{}]}`), &o); err != nil {
		t.Fatal(err)
	}
	if o.Items[0].RewardPromotionId == nil || o.Items[1].RewardPromotionId != nil {
		t.Errorf("items = %+v", o.Items)
	}
}
