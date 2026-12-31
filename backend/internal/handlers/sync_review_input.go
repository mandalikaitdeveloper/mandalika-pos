package handlers

import (
	"encoding/json"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
	syncpkg "github.com/mandalika/pos-backend/internal/sync"
	"github.com/mandalika/pos-backend/internal/write"
)

// Limits for POST /sync/review-items and the resolve note (spec §4.3/§4.4).
const (
	maxReviewReports    = 200
	maxReviewKeyLen     = 200
	maxReviewCodeLen    = 40
	maxReviewTextRunes  = 1000
	maxResolveNoteRunes = 500
)

// serverReviewKey is the form of the key of an entry the server writes itself (a sale sent under the
// key of another: "<device>:<uuid>:<12 hex>"). No tablet key ends like this, and a report under one is
// skipped, so it cannot stand in the place of the server's entry.
var serverReviewKey = regexp.MustCompile(`:[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}:[0-9a-f]{12}$`)

var reviewOpTypes = map[string]bool{
	"order": true, "refund": true, "void": true, "shift_open": true, "shift_close": true,
	"cash_flow": true, "customer_create": true, "transfer_receive": true,
}

var (
	errReviewBatchSize = errors.New("items must hold 1-200 review items")
	errResolveNote     = errors.New("catatan wajib diisi (1-500 karakter)")
)

// reviewReportIn is one item of a tablet check-in, as sent.
type reviewReportIn struct {
	IdempotencyKey   string          `json:"idempotencyKey"`
	Type             string          `json:"type"`
	ReviewCode       string          `json:"reviewCode"`
	ReviewReason     string          `json:"reviewReason"`
	LastError        string          `json:"lastError"`
	OwnerUserID      string          `json:"ownerUserId"`
	CapturedOutletID string          `json:"capturedOutletId"`
	ClientCreatedAt  string          `json:"clientCreatedAt"`
	Payload          json.RawMessage `json:"payload"`
}

// decodeReviewReports unmarshals each raw item on its own and drops the ones that do
// not fit the wire shape (e.g. a number where a string belongs), so one bad item
// cannot fail the whole check-in.
func decodeReviewReports(raw []json.RawMessage) []reviewReportIn {
	out := make([]reviewReportIn, 0, len(raw))
	for _, m := range raw {
		var it reviewReportIn
		if err := json.Unmarshal(m, &it); err != nil {
			continue
		}
		out = append(out, it)
	}
	return out
}

// normalizeReviewReports validates a check-in. A wrong batch size rejects the
// request; an invalid single item is skipped (the reply only lists resolved
// keys, so a skipped item is simply reported again next time).
func normalizeReviewReports(in []reviewReportIn) ([]write.SyncReviewReport, error) {
	if len(in) == 0 || len(in) > maxReviewReports {
		return nil, errReviewBatchSize
	}
	out := make([]write.SyncReviewReport, 0, len(in))
	seen := make(map[string]bool, len(in))
	for _, it := range in {
		key := strings.TrimSpace(it.IdempotencyKey)
		if key == "" || len(key) > maxReviewKeyLen || seen[key] || !reviewOpTypes[it.Type] || serverReviewKey.MatchString(key) {
			continue
		}
		at, err := time.Parse(time.RFC3339Nano, it.ClientCreatedAt)
		if err != nil {
			continue
		}
		seen[key] = true
		out = append(out, write.SyncReviewReport{
			Key:              key,
			OpType:           it.Type,
			ReviewCode:       clipText(strings.TrimSpace(it.ReviewCode), maxReviewCodeLen),
			ReviewReason:     clipText(it.ReviewReason, maxReviewTextRunes),
			LastError:        clipText(it.LastError, maxReviewTextRunes),
			OwnerUserID:      uuidOrEmpty(it.OwnerUserID),
			CapturedOutletID: uuidOrEmpty(it.CapturedOutletID),
			Payload:          reportedPayload(it.Type, it.Payload),
			ClientCreatedAt:  at,
		})
	}
	return out, nil
}

// reportedPayload cuts a large sale the way the server's own entries are cut, so that what is compared
// when an entry closes stays on it.
func reportedPayload(opType string, raw json.RawMessage) []byte {
	if opType == "order" {
		return syncpkg.ReviewPayload(raw)
	}
	return write.SanitizeReviewPayload(raw)
}

// clipText removes NUL (PostgreSQL rejects it in text) and caps the rune count.
func clipText(s string, max int) string {
	s = strings.ReplaceAll(s, "\x00", "")
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	return string([]rune(s)[:max])
}

func uuidOrEmpty(s string) string {
	if _, err := uuid.Parse(s); err != nil {
		return ""
	}
	return s
}

func normalizeResolveNote(s string) (string, error) {
	n := strings.TrimSpace(s)
	if n == "" || utf8.RuneCountInString(n) > maxResolveNoteRunes {
		return "", errResolveNote
	}
	return n, nil
}
