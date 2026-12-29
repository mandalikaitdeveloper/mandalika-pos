package handlers

import (
	"bytes"
	"encoding/json"
	"errors"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/mandalika/pos-backend/internal/ota"
)

const otaTestBucket = "test-ota-bucket"

func validOtaPublish() ota.Release {
	return ota.Release{Platform: "android", Version: "1.0.1",
		URL:      "https://storage.googleapis.com/test-ota-bucket/pos/android/9/1.0.1.zip",
		Checksum: strings.Repeat("0123456789abcdef", 4), NativeVersionCode: 9,
		CommitSHA: "0123456789abcdef0123456789abcdef01234567", ReleaseType: "test"}
}

func TestValidateOtaPublish(t *testing.T) {
	const base = "https://storage.googleapis.com/test-ota-bucket/pos/android/"
	url := func(u string) func(r *ota.Release) { return func(r *ota.Release) { r.URL = u } }
	tests := []struct {
		name   string
		mutate func(r *ota.Release)
		want   error
	}{
		{"valid", func(r *ota.Release) {}, nil},
		{"valid production", func(r *ota.Release) { r.ReleaseType = "production" }, nil},
		{"missing version", func(r *ota.Release) { r.Version = "" }, errOtaMissingFields},
		{"missing url", url(""), errOtaMissingFields},
		{"missing checksum", func(r *ota.Release) { r.Checksum = "" }, errOtaMissingFields},
		{"another platform", func(r *ota.Release) { r.Platform = "ios" }, errOtaPlatform},
		{"missing commit sha", func(r *ota.Release) { r.CommitSHA = "" }, errOtaCommitSha},
		{"short commit sha", func(r *ota.Release) { r.CommitSHA = "0123abc" }, errOtaCommitSha},
		{"uppercase commit sha", func(r *ota.Release) { r.CommitSHA = "0123456789ABCDEF0123456789ABCDEF01234567" }, errOtaCommitSha},
		{"non-hex commit sha", func(r *ota.Release) { r.CommitSHA = "g123456789abcdef0123456789abcdef01234567" }, errOtaCommitSha},
		{"native code zero", func(r *ota.Release) { r.NativeVersionCode = 0 }, errOtaNativeVersionCode},
		{"native code over int32", func(r *ota.Release) { r.NativeVersionCode = math.MaxInt32 + 1 }, errOtaNativeVersionCode},
		{"native code max int32", func(r *ota.Release) { r.NativeVersionCode, r.URL = math.MaxInt32, base+"2147483647/1.0.1.zip" }, nil},
		{"native code negative", func(r *ota.Release) { r.NativeVersionCode = -1 }, errOtaNativeVersionCode},
		{"version with a v", func(r *ota.Release) { r.Version = "v1.0.1" }, errOtaVersion},
		{"two-part version", func(r *ota.Release) { r.Version = "1.0" }, errOtaVersion},
		{"other host", url("https://example.invalid/test-ota-bucket/pos/android/9/1.0.1.zip"), errOtaURL},
		{"other bucket", url("https://storage.googleapis.com/another/pos/android/9/1.0.1.zip"), errOtaURL},
		{"path without the build", url(base + "1.0.1.zip"), errOtaURL},
		{"another build in the path", url(base + "10/1.0.1.zip"), errOtaURL},
		{"another version in the path", url(base + "9/1.0.2.zip"), errOtaURL},
		{"query appended", url(base + "9/1.0.1.zip?x=1"), errOtaURL},
		{"uppercase checksum", func(r *ota.Release) { r.Checksum = strings.Repeat("0123456789ABCDEF", 4) }, errOtaChecksum},
		{"63 character checksum", func(r *ota.Release) { r.Checksum = r.Checksum[:63] }, errOtaChecksum},
		{"missing release type", func(r *ota.Release) { r.ReleaseType = "" }, errOtaReleaseType},
		{"unknown release type", func(r *ota.Release) { r.ReleaseType = "beta" }, errOtaReleaseType},
		// An older release script sends the old address and no type: the address is what it is told.
		{"old script", func(r *ota.Release) { r.URL, r.ReleaseType = base+"1.0.1.zip", "" }, errOtaURL},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			r := validOtaPublish()
			tt.mutate(&r)
			if got := validateOtaPublish(r, otaTestBucket); !errors.Is(got, tt.want) {
				t.Errorf("got %v want %v", got, tt.want)
			}
		})
	}
}

// publishOta posts one publish request to a handler with no database.
func publishOta(t *testing.T, h *Handlers, in ota.Release) (int, string) {
	t.Helper()
	body, err := json.Marshal(in)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	h.OtaPublish(rec, httptest.NewRequest(http.MethodPost, "/api/v1/ota/publish", bytes.NewReader(body)))
	var out struct {
		Error string `json:"error"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &out)
	return rec.Code, out.Error
}

// A nil Write proves that nothing is stored.
func TestOtaPublishWithoutBucket(t *testing.T) {
	code, msg := publishOta(t, &Handlers{}, validOtaPublish())
	if code != http.StatusServiceUnavailable || msg != "OTA_BUCKET is not set on this server" {
		t.Errorf("got %d %q", code, msg)
	}
}

// The release script prints the answer, so the expected address has to be in it.
func TestOtaPublishNamesTheExpectedAddress(t *testing.T) {
	in := validOtaPublish()
	in.URL, in.ReleaseType = "https://storage.googleapis.com/test-ota-bucket/pos/android/1.0.1.zip", ""
	code, msg := publishOta(t, &Handlers{otaBucket: otaTestBucket}, in)
	want := "url must be exactly https://storage.googleapis.com/test-ota-bucket/pos/android/9/1.0.1.zip; use scripts/ota-release.sh from the current branch"
	if code != http.StatusBadRequest || msg != want {
		t.Errorf("got %d %q", code, msg)
	}
}

// A nil Repo proves the early return never reaches the DB (it would panic).
func TestOtaCheckWithoutUsableVersionCodeIsNoRelease(t *testing.T) {
	bodies := []string{`{}`, `{"version_code":"0"}`, `{"version_code":"abc"}`, `{"version_name":"builtin"}`, `{not json`}
	for _, b := range bodies {
		t.Run(b, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPost, "/api/v1/ota/check", strings.NewReader(b))
			rec := httptest.NewRecorder()
			(&Handlers{}).OtaCheck(rec, req)
			if rec.Code != http.StatusOK {
				t.Fatalf("status %d", rec.Code)
			}
			var got struct {
				Message string `json:"message"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if got.Message != "no release" {
				t.Errorf("message %q", got.Message)
			}
		})
	}
}

func TestOtaOpaqueID(t *testing.T) {
	tests := []struct{ name, in, want string }{
		{"uuid kept", "0b9f3e5c-7d3a-4b8e-9f10-2a6c1d5e7f80", "0b9f3e5c-7d3a-4b8e-9f10-2a6c1d5e7f80"},
		{"trimmed", "  abc  ", "abc"},
		{"empty", "", ""},
		{"newline injection dropped", "abc\nlevel=ERROR msg=forged", ""},
		{"spaces dropped", "a b", ""},
		{"too long dropped", strings.Repeat("a", otaMaxIDLen+1), ""},
		{"max length kept", strings.Repeat("a", otaMaxIDLen), strings.Repeat("a", otaMaxIDLen)},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := otaOpaqueID(tt.in); got != tt.want {
				t.Errorf("got %q want %q", got, tt.want)
			}
		})
	}
}

func captureLogs(t *testing.T) *bytes.Buffer {
	t.Helper()
	var buf bytes.Buffer
	prev := slog.Default()
	slog.SetDefault(slog.New(slog.NewTextHandler(&buf, &slog.HandlerOptions{Level: slog.LevelInfo})))
	t.Cleanup(func() { slog.SetDefault(prev) })
	return &buf
}

// The adoption trail: /ota/check logs Capgo's opaque device_id/custom_id and nothing else about
// the caller (no IP, headers or body). Early-return path, so a nil Repo proves no DB hit.
func TestOtaCheckLogsOpaqueIDs(t *testing.T) {
	buf := captureLogs(t)
	body := `{"platform":"android","version_name":"builtin","device_id":"dev-123","custom_id":"outlet-9","version_code":"abc"}`
	req := httptest.NewRequest(http.MethodPost, "/api/v1/ota/check", strings.NewReader(body))
	req.RemoteAddr = "203.0.113.7:4444"
	req.Header.Set("User-Agent", "secret-agent")
	rec := httptest.NewRecorder()
	(&Handlers{}).OtaCheck(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	out := buf.String()
	for _, want := range []string{"ota check", "device_id=dev-123", "custom_id=outlet-9", "version_name=builtin", "offered=false"} {
		if !strings.Contains(out, want) {
			t.Errorf("log missing %q:\n%s", want, out)
		}
	}
	for _, leak := range []string{"203.0.113.7", "secret-agent"} {
		if strings.Contains(out, leak) {
			t.Errorf("log leaks %q:\n%s", leak, out)
		}
	}
	if strings.Contains(rec.Body.String(), "dev-123") {
		t.Errorf("response echoes the device id: %s", rec.Body.String())
	}
}

func TestOtaCheckDropsHostileIDs(t *testing.T) {
	buf := captureLogs(t)
	body := `{"device_id":"x\ny","custom_id":12345}`
	rec := httptest.NewRecorder()
	(&Handlers{}).OtaCheck(rec, httptest.NewRequest(http.MethodPost, "/api/v1/ota/check", strings.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	if out := buf.String(); strings.Contains(out, "x\ny") || strings.Contains(out, "x\\ny") || !strings.Contains(out, `device_id=""`) {
		t.Errorf("hostile id not dropped:\n%s", out)
	}
}

// The exact body a built-in-bundle device (APK 2.1, versionCode 12) sends: version_build is
// decoded and logged sanitized. No Repo seam here, so the offered path is covered by
// ota.TestDecideBuiltinReportedAsApkVersionName; this proves the decode + log + no-DB fail-safe.
func TestOtaCheckDecodesVersionBuild(t *testing.T) {
	buf := captureLogs(t)
	body := `{"platform":"android","device_id":"dev-1","app_id":"com.mandalika.pos","custom_id":"","version_build":"2.1","version_code":"abc","version_os":"15","version_name":"2.1","plugin_version":"8.50.2"}`
	rec := httptest.NewRecorder()
	(&Handlers{}).OtaCheck(rec, httptest.NewRequest(http.MethodPost, "/api/v1/ota/check", strings.NewReader(body)))
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	if out := buf.String(); !strings.Contains(out, "version_build=2.1") || !strings.Contains(out, "version_name=2.1") {
		t.Errorf("log missing version_build/version_name:\n%s", out)
	}
}

func TestOtaCheckDropsHostileVersionBuild(t *testing.T) {
	buf := captureLogs(t)
	body := `{"version_build":"2.1\nforged=1","version_code":"abc"}`
	rec := httptest.NewRecorder()
	(&Handlers{}).OtaCheck(rec, httptest.NewRequest(http.MethodPost, "/api/v1/ota/check", strings.NewReader(body)))
	if out := buf.String(); strings.Contains(out, "forged") || !strings.Contains(out, `version_build=""`) {
		t.Errorf("hostile version_build not dropped:\n%s", out)
	}
}
