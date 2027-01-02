package write

import (
	"fmt"

	"github.com/google/uuid"

	"github.com/mandalika/pos-backend/internal/apperr"
)

// TransferLoc is a polymorphic transfer endpoint (source or destination).
type TransferLoc struct {
	Kind string `json:"kind"` // "outlet" | "warehouse"
	ID   string `json:"id"`
}

func validLocKind(kind string) bool { return kind == "outlet" || kind == "warehouse" }

// sameLoc reports a self-transfer (source and dest are the same place).
func sameLoc(a, b TransferLoc) bool { return a.Kind == b.Kind && a.ID == b.ID }

// transferTransition returns the status a transfer moves to when `action` is
// applied while in `from`, or an error if the action is not allowed there.
// Actions: "send" (draft→in_transit), "receive" (in_transit→completed),
// "cancel" (draft|in_transit→cancelled).
func transferTransition(from, action string) (string, error) {
	switch action {
	case "send":
		if from == "draft" {
			return "in_transit", nil
		}
	case "receive":
		if from == "in_transit" {
			return "completed", nil
		}
	case "cancel":
		if from == "draft" || from == "in_transit" {
			return "cancelled", nil
		}
	}
	return "", errTransitionDenied(from)
}

// errTransitionDenied is the domain error for an action applied in a status that
// does not allow it. Also returned when a guarded status UPDATE matches no row.
func errTransitionDenied(from string) error {
	return apperr.Wrap(apperr.Conflict, fmt.Errorf("aksi tidak diizinkan dari status '%s'", from))
}

// ErrCancelSentSourceOnly refuses the cancel of a sent transfer by someone who may only drop
// its draft: the goods go back to the source, so its outlet decides.
var ErrCancelSentSourceOnly = apperr.New(apperr.Forbidden, MsgCancelSentSourceOnly)

// MsgCancelSentSourceOnly is the text the caller reads with it.
const MsgCancelSentSourceOnly = "Hanya outlet asal yang bisa membatalkan transfer yang sudah dikirim."

// The texts of a transfer whose count waits for a second person.
const (
	MsgReceiveWaiting     = "Penerimaan transfer ini menunggu persetujuan."
	MsgCancelWhileWaiting = "Penerimaan transfer ini menunggu persetujuan. Setujui atau tolak dulu."
)

// errCompetingReceipt is returned when a receive finds the transfer already
// completed by a different receive. The text matches errTransitionDenied so the
// message every client sees today is unchanged; only the machine code differs.
func errCompetingReceipt(from string) error {
	return apperr.Wrap(apperr.CompetingReceipt, fmt.Errorf("aksi tidak diizinkan dari status '%s'", from))
}

// errReceivedTooLarge keeps a received count within the stock columns, also while it only waits.
func errReceivedTooLarge() error {
	return apperr.Wrap(apperr.Rejected, fmt.Errorf("jumlah terima tidak boleh lebih dari %d", MaxReceiptQty))
}

// The refusals of a receipt that does not name every line of its transfer once.
var (
	errReceiveForeignLine  = apperr.New(apperr.Rejected, "Ada baris yang bukan bagian dari transfer ini. Muat ulang transfer ini, lalu hitung lagi.")
	errReceiveRepeatedLine = apperr.New(apperr.Rejected, "Ada baris yang dikirim lebih dari sekali. Muat ulang transfer ini, lalu hitung lagi.")
	errReceiveMissingLine  = apperr.New(apperr.Rejected, "Semua baris transfer wajib diisi. Isi 0 untuk barang yang tidak datang.")
)

// receivedPerLine resolves the received qty of every line (same order as lines) from a
// payload keyed by product+size, not by line id. The payload names every line exactly once,
// 0 for what did not arrive. Create refuses two lines of the same product+size, but legacy
// rows can still hold them: such a key takes one entry up to one per line, and the entries
// are summed and spread over its lines in order (each capped at its sent qty, the surplus
// landing on the last line). Product ids are compared as uuids.
func receivedPerLine(lines []transferLine, items []TransferReceiveItem) ([]int, error) {
	count := map[string]int{}
	for _, l := range lines {
		count[l.pid+"|"+l.size]++
	}
	named, left := map[string]int{}, map[string]int{}
	for _, it := range items {
		if it.ReceivedQty < 0 {
			return nil, apperr.Wrap(apperr.Rejected, fmt.Errorf("jumlah terima tidak boleh negatif"))
		}
		if it.ReceivedQty > MaxReceiptQty {
			return nil, errReceivedTooLarge()
		}
		pid, e := uuid.Parse(it.ProductID)
		k := pid.String() + "|" + it.VariantSize
		if e != nil || count[k] == 0 {
			return nil, errReceiveForeignLine
		}
		if named[k]++; named[k] > count[k] {
			return nil, errReceiveRepeatedLine
		}
		left[k] += it.ReceivedQty
	}
	if len(named) < len(count) {
		return nil, errReceiveMissingLine
	}
	seen := map[string]int{}
	out := make([]int, len(lines))
	for i, l := range lines {
		k := l.pid + "|" + l.size
		seen[k]++
		got := left[k]
		if got > MaxReceiptQty {
			return nil, errReceivedTooLarge()
		}
		if seen[k] < count[k] && l.sent < got {
			got = l.sent
		}
		out[i] = got
		left[k] -= got
	}
	return out, nil
}

// transferDiff is received minus sent (negative = shortfall, positive = surplus).
func transferDiff(sent, received int) int { return received - sent }
