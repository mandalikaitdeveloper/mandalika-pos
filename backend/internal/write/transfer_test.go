package write

import (
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/mandalika/pos-backend/internal/apperr"
)

func TestValidLocKind(t *testing.T) {
	for _, tt := range []struct {
		kind string
		want bool
	}{
		{"outlet", true}, {"warehouse", true}, {"", false}, {"shop", false},
	} {
		if got := validLocKind(tt.kind); got != tt.want {
			t.Fatalf("validLocKind(%q)=%v want %v", tt.kind, got, tt.want)
		}
	}
}

func TestSameLoc(t *testing.T) {
	a := TransferLoc{Kind: "outlet", ID: "1"}
	if !sameLoc(a, TransferLoc{Kind: "outlet", ID: "1"}) {
		t.Fatal("expected same")
	}
	if sameLoc(a, TransferLoc{Kind: "warehouse", ID: "1"}) {
		t.Fatal("different kind must not be same")
	}
	if sameLoc(a, TransferLoc{Kind: "outlet", ID: "2"}) {
		t.Fatal("different id must not be same")
	}
}

func TestTransferTransition(t *testing.T) {
	tests := []struct {
		from, action, want string
		wantErr            bool
	}{
		{"draft", "send", "in_transit", false},
		{"in_transit", "receive", "completed", false},
		{"draft", "cancel", "cancelled", false},
		{"in_transit", "cancel", "cancelled", false},
		{"completed", "cancel", "", true},
		{"cancelled", "send", "", true},
		{"in_transit", "send", "", true},
		{"draft", "receive", "", true},
		{"draft", "bogus", "", true},
	}
	for _, tt := range tests {
		got, err := transferTransition(tt.from, tt.action)
		if (err != nil) != tt.wantErr {
			t.Fatalf("transition(%q,%q) err=%v wantErr=%v", tt.from, tt.action, err, tt.wantErr)
		}
		if got != tt.want {
			t.Fatalf("transition(%q,%q)=%q want %q", tt.from, tt.action, got, tt.want)
		}
	}
}

func TestTransferDiff(t *testing.T) {
	if transferDiff(10, 7) != -3 {
		t.Fatal("shortfall should be negative")
	}
	if transferDiff(10, 12) != 2 {
		t.Fatal("surplus should be positive")
	}
	if transferDiff(5, 5) != 0 {
		t.Fatal("equal should be zero")
	}
}

func TestValidateItemsRefusesDuplicateLines(t *testing.T) {
	const p = "00000000-0000-4000-8901-000000000001"
	for _, tt := range []struct {
		name    string
		items   []TransferItemInput
		wantErr bool
	}{
		{"distinct sizes", []TransferItemInput{{p, "M", 2}, {p, "L", 3}}, false},
		{"same product and size", []TransferItemInput{{p, "M", 2}, {p, "M", 3}}, true},
		{"same uuid spelled differently", []TransferItemInput{{p, "M", 2}, {"{" + p + "}", "M", 1}}, true},
		{"same uuid upper case", []TransferItemInput{{"0000000a-0000-4000-8901-00000000000b", "M", 2}, {"0000000A-0000-4000-8901-00000000000B", "M", 1}}, true},
		{"unreadable id", []TransferItemInput{{"p1", "M", 1}}, true},
		{"hyphens in other places", []TransferItemInput{{p, "M", 2}, {"00000000-00004000-89010000-00000001", "M", 1}}, true},
		{"empty", nil, true},
		{"zero qty", []TransferItemInput{{p, "M", 0}}, true},
	} {
		if err := validateItems(tt.items); (err != nil) != tt.wantErr {
			t.Errorf("%s: err=%v wantErr=%v", tt.name, err, tt.wantErr)
		}
	}
}

func TestReceivedPerLine(t *testing.T) {
	const p, q = "0000000a-0000-4000-8901-00000000000b", "0000000c-0000-4000-8901-00000000000d"
	ln := func(id, size string, sent int) transferLine {
		return transferLine{id: id, pid: p, size: size, sent: sent}
	}
	item := func(size string, qty int) TransferReceiveItem {
		return TransferReceiveItem{ProductID: p, VariantSize: size, ReceivedQty: qty}
	}
	of := func(pid, size string, qty int) TransferReceiveItem {
		return TransferReceiveItem{ProductID: pid, VariantSize: size, ReceivedQty: qty}
	}
	dup := []transferLine{ln("a", "M", 2), ln("b", "M", 3)}
	single := []transferLine{ln("a", "M", 5)}
	two := []transferLine{ln("a", "M", 5), {id: "b", pid: q, size: "M", sent: 3}}
	for _, tt := range []struct {
		name  string
		lines []transferLine
		items []TransferReceiveItem
		want  []int
	}{
		{"single line in full", single, []TransferReceiveItem{item("M", 5)}, []int{5}},
		{"single line short", single, []TransferReceiveItem{item("M", 4)}, []int{4}},
		{"an id in capitals books its own number", two,
			[]TransferReceiveItem{of(strings.ToUpper(q), "M", 1), of(strings.ToUpper(p), "M", 4)}, []int{4, 1}},
		{"duplicate lines itemized entries are summed", dup, []TransferReceiveItem{item("M", 2), item("M", 3)}, []int{2, 3}},
		{"duplicate lines one total fills in order", dup, []TransferReceiveItem{item("M", 4)}, []int{2, 2}},
		{"duplicate lines surplus lands on the last line", dup, []TransferReceiveItem{item("M", 7)}, []int{2, 5}},
		{"duplicate lines zero", dup, []TransferReceiveItem{item("M", 0)}, []int{0, 0}},
		{"duplicate lines beside another line", []transferLine{ln("a", "M", 2), ln("b", "M", 3), ln("c", "XL", 1)},
			[]TransferReceiveItem{item("XL", 1), item("M", 1)}, []int{1, 0, 1}},
	} {
		got, err := receivedPerLine(tt.lines, tt.items)
		if err != nil {
			t.Errorf("%s: %v", tt.name, err)
			continue
		}
		if fmt.Sprint(got) != fmt.Sprint(tt.want) {
			t.Errorf("%s: got %v want %v", tt.name, got, tt.want)
		}
	}
	for _, tt := range []struct {
		name  string
		lines []transferLine
		items []TransferReceiveItem
		want  error
	}{
		{"no lines at all", single, nil, errReceiveMissingLine},
		{"no lines for duplicate lines", dup, []TransferReceiveItem{}, errReceiveMissingLine},
		{"one line of two left out", two, []TransferReceiveItem{item("M", 5)}, errReceiveMissingLine},
		{"unknown size", single, []TransferReceiveItem{item("M", 5), item("L", 1)}, errReceiveForeignLine},
		{"unknown product", single, []TransferReceiveItem{item("M", 5), of(q, "M", 1)}, errReceiveForeignLine},
		{"unreadable id", single, []TransferReceiveItem{of("p", "M", 5)}, errReceiveForeignLine},
		{"a line twice", single, []TransferReceiveItem{item("M", 1), item("M", 4)}, errReceiveRepeatedLine},
		{"a line twice, once in capitals", single,
			[]TransferReceiveItem{item("M", 1), of(strings.ToUpper(p), "M", 4)}, errReceiveRepeatedLine},
		{"more entries than duplicate lines", dup,
			[]TransferReceiveItem{item("M", 1), item("M", 1), item("M", 1)}, errReceiveRepeatedLine},
	} {
		// The code decides what a tablet does with the refusal: without one it is sent again and again.
		got, err := receivedPerLine(tt.lines, tt.items)
		if code, _ := apperr.CodeOf(err); !errors.Is(err, tt.want) || code != apperr.Rejected {
			t.Errorf("%s: got %v, error %v (code %q), want %v as rejected", tt.name, got, err, code, tt.want)
		}
	}
	// A count above the receipt limit is refused, also when the entries of a split line add up to it.
	for _, over := range [][]TransferReceiveItem{
		{item("M", MaxReceiptQty+1)},
		{item("M", MaxReceiptQty), item("M", MaxReceiptQty)},
	} {
		if _, err := receivedPerLine(dup, over); err == nil || !strings.Contains(err.Error(), "tidak boleh lebih dari") {
			t.Fatalf("%v: %v", over, err)
		}
	}
	if _, err := receivedPerLine(dup, []TransferReceiveItem{item("M", -1)}); err == nil {
		t.Error("negative received qty must be refused")
	}
}
