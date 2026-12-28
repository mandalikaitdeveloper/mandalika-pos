package write

import (
	"encoding/json"
	"testing"
)

// The completion's idempotency payload holds these items: without the new fields its bytes must
// not change between releases.
func TestStockCountItemWithoutTheMovementFieldsKeepsItsBytes(t *testing.T) {
	qty, seen := 8, int64(0)
	item := StockCountItem{ProductID: "p", ProductName: "n", VariantSize: "s", SKU: "k", FrozenQty: 10, ActualQty: &qty}
	const before = `{"productId":"p","productName":"n","variantSize":"s","sku":"k","frozenQty":10,"actualQty":8,"difference":null}`
	if raw, err := json.Marshal(item); err != nil || string(raw) != before {
		t.Fatalf("%s %v", raw, err)
	}
	item.MovementSeen, item.CountedWhen = &seen, countedBeforeMovement
	want := before[:len(before)-1] + `,"movementSeen":0,"countedWhen":"before_movement"}`
	if raw, err := json.Marshal(item); err != nil || string(raw) != want {
		t.Fatalf("%s %v", raw, err)
	}
}
