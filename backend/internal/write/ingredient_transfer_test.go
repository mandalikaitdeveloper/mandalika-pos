package write

import (
	"errors"
	"strings"
	"testing"
)

func TestValidateIngTransfer(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name string
		in   IngredientTransferCreate
		ok   bool
	}{
		{
			"happy warehouse→warehouse",
			IngredientTransferCreate{
				Source: TransferLoc{Kind: "warehouse", ID: "src"},
				Dest:   TransferLoc{Kind: "warehouse", ID: "dst"},
				Items:  []IngredientTransferItemInput{{IngredientID: "i1", Qty: 1.5}},
			},
			true,
		},
		{
			"happy outlet→warehouse",
			IngredientTransferCreate{
				Source: TransferLoc{Kind: "outlet", ID: "outlet1"},
				Dest:   TransferLoc{Kind: "warehouse", ID: "wh1"},
				Items:  []IngredientTransferItemInput{{IngredientID: "i1", Qty: 2}},
			},
			true,
		},
		{
			"same src/dst",
			IngredientTransferCreate{
				Source: TransferLoc{Kind: "warehouse", ID: "a"},
				Dest:   TransferLoc{Kind: "warehouse", ID: "a"},
				Items:  []IngredientTransferItemInput{{IngredientID: "i1", Qty: 1}},
			},
			false,
		},
		{
			"empty items",
			IngredientTransferCreate{
				Source: TransferLoc{Kind: "warehouse", ID: "src"},
				Dest:   TransferLoc{Kind: "outlet", ID: "dst"},
			},
			false,
		},
		{
			"zero qty",
			IngredientTransferCreate{
				Source: TransferLoc{Kind: "warehouse", ID: "src"},
				Dest:   TransferLoc{Kind: "outlet", ID: "dst"},
				Items:  []IngredientTransferItemInput{{IngredientID: "i1", Qty: 0}},
			},
			false,
		},
		{
			"bad source kind",
			IngredientTransferCreate{
				Source: TransferLoc{Kind: "shelf", ID: "s1"},
				Dest:   TransferLoc{Kind: "warehouse", ID: "d1"},
				Items:  []IngredientTransferItemInput{{IngredientID: "i1", Qty: 1}},
			},
			false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateIngTransfer(tc.in)
			if tc.ok && err != nil {
				t.Fatalf("want ok, got %v", err)
			}
			if !tc.ok && err == nil {
				t.Fatal("want error, got nil")
			}
		})
	}
}

func TestRequireExactIngLines(t *testing.T) {
	t.Parallel()
	const a, b, other = "0000000a-0000-4000-8901-00000000000b", "0000000c-0000-4000-8901-00000000000d", "0000000e-0000-4000-8901-00000000000f"
	items := func(ids ...string) []IngredientTransferReceiveItem {
		out := []IngredientTransferReceiveItem{}
		for _, id := range ids {
			out = append(out, IngredientTransferReceiveItem{ItemID: id})
		}
		return out
	}
	for _, tt := range []struct {
		name  string
		items []IngredientTransferReceiveItem
		want  error
	}{
		{"every line once", items(b, a), nil},
		{"an id in capitals", items(strings.ToUpper(a), b), nil},
		{"no lines at all", nil, errReceiveMissingLine},
		{"one line left out", items(a), errReceiveMissingLine},
		{"a line twice", items(a, b, a), errReceiveRepeatedLine},
		{"a line twice, once in capitals", items(a, strings.ToUpper(a), b), errReceiveRepeatedLine},
		{"a foreign line", items(a, b, other), errReceiveForeignLine},
		{"an unreadable id", items(a, b, "x"), errReceiveForeignLine},
	} {
		if err := requireExactIngLines([]string{a, b}, tt.items); !errors.Is(err, tt.want) {
			t.Errorf("%s: %v, want %v", tt.name, err, tt.want)
		}
	}
}
