package erp

import (
	"encoding/json"
	"os"
	"reflect"
	"slices"
	"testing"
)

// The Backoffice turns every hold reason into a sentence and reads the same list in its
// own test, so a changed server text fails here first.
func TestHoldReasonsMatchTheSharedList(t *testing.T) {
	raw, err := os.ReadFile("testdata/hold_reasons.json")
	if err != nil {
		t.Fatal(err)
	}
	var rows []struct {
		Cause          string  `json:"cause"`
		HoldReason     string  `json:"holdReason"`
		LastError      *string `json:"lastError"`
		LastHTTPStatus *int    `json:"lastHttpStatus"`
	}
	if err := json.Unmarshal(raw, &rows); err != nil {
		t.Fatal(err)
	}

	built := func(in BuildInput) outcome {
		t.Helper()
		_, hold, err := BuildDocument(in)
		if err != nil {
			t.Fatal(err)
		}
		return outcome{holdReason: hold}
	}
	unmapped := movement("a", -1)
	unmapped.FgCode = ""
	noCode := input("sale", movement("a", -1))
	noCode.LocationCode = ""
	warehouse := input("sale", movement("a", -1))
	warehouse.Header.LocationType, warehouse.Header.LocationID = "warehouse", "w1"
	written := map[string]outcome{
		"product":   built(input("sale", unmapped)),
		"outlet":    built(noCode),
		"warehouse": built(warehouse),
		"erp_location": classify(Response{Status: 422, Body: erpErr("ValidationError", "VALIDATION_ERROR", "Validasi gagal",
			`[{"code":"custom","path":["location","code"],"message":"Outlet tidak dikenal atau tidak diatur untuk client ini"}]`)},
			nil, 0, "abc123", "d1", Config{}),
	}

	causes := make([]string, 0, len(rows))
	for _, row := range rows {
		causes = append(causes, row.Cause)
		got := written[row.Cause]
		if got.holdReason != row.HoldReason {
			t.Errorf("%s: hold reason = %q, want %q", row.Cause, got.holdReason, row.HoldReason)
		}
		var lastError *string
		if got.lastError != "" {
			lastError = &got.lastError
		}
		if !reflect.DeepEqual(lastError, row.LastError) || !reflect.DeepEqual(got.httpStatus, row.LastHTTPStatus) {
			t.Errorf("%s: last error and status = %q %v, want %v %v", row.Cause, got.lastError, got.httpStatus, row.LastError, row.LastHTTPStatus)
		}
	}
	slices.Sort(causes)
	if want := []string{"erp_location", "outlet", "product", "warehouse"}; !slices.Equal(causes, want) {
		t.Errorf("causes = %v, want %v", causes, want)
	}
}
