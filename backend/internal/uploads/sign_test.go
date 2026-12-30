package uploads

import (
	"crypto/sha1"
	"encoding/hex"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"testing"

	"github.com/google/uuid"
)

var testSigner = &Signer{CloudName: "demo", APIKey: "key", APISecret: "secret"}

func sha1Hex(s string) string {
	sum := sha1.Sum([]byte(s))
	return hex.EncodeToString(sum[:])
}

// The example of the picture service's own documentation.
func TestSignFieldsMatchesTheDocumentedExample(t *testing.T) {
	got := signFields(map[string]string{
		"timestamp": "1315060510",
		"public_id": "sample_image",
		"eager":     "w_400,h_300,c_pad|w_260,h_200,c_crop",
	}, "abcd")
	if want := "bfd09f95f331f558cbd1320e67aa8d488770583e"; got != want {
		t.Fatalf("signature = %s, want %s", got, want)
	}
}

func TestSignFieldsKeepsValuesApart(t *testing.T) {
	joined := signFields(map[string]string{"folder": "x&overwrite=true"}, "secret")
	separate := signFields(map[string]string{"folder": "x", "overwrite": "true"}, "secret")
	if joined == separate {
		t.Fatalf("one value signs like two fields: %s", joined)
	}
	if want := sha1Hex("folder=x%26overwrite=true" + "secret"); joined != want {
		t.Fatalf("signature = %s, want %s", joined, want)
	}
}

func TestPermitWithoutFieldsSignsFolderAndTimestamp(t *testing.T) {
	sig, err := testSigner.Sign("mandalika-pos/outlets", false)
	if err != nil {
		t.Fatal(err)
	}
	want := sha1Hex("folder=mandalika-pos/outlets&timestamp=" + strconv.FormatInt(sig.Timestamp, 10) + "secret")
	if sig.Signature != want {
		t.Fatalf("signature = %s, want %s", sig.Signature, want)
	}
	if sig.Fields != nil {
		t.Fatalf("fields = %v, want none", sig.Fields)
	}
	if sig.Folder != "mandalika-pos/outlets" || sig.APIKey != "key" || sig.CloudName != "demo" {
		t.Fatalf("answer = %+v", sig)
	}
}

func TestPermitForOnePicture(t *testing.T) {
	sig, err := testSigner.Sign("mandalika-pos/settings", true)
	if err != nil {
		t.Fatal(err)
	}
	id := sig.Fields["public_id"]
	if _, err := uuid.Parse(id); err != nil {
		t.Fatalf("public_id = %q: %v", id, err)
	}
	ts := strconv.FormatInt(sig.Timestamp, 10)
	want := map[string]string{
		"allowed_formats": "jpg,png,webp",
		"folder":          "mandalika-pos/settings",
		"overwrite":       "false",
		"public_id":       id,
		"timestamp":       ts,
	}
	if !reflect.DeepEqual(sig.Fields, want) {
		t.Fatalf("fields = %v, want %v", sig.Fields, want)
	}
	if sig.Folder != "mandalika-pos/settings" {
		t.Fatalf("folder = %q", sig.Folder)
	}
	parts := make([]string, 0, len(sig.Fields))
	for k, v := range sig.Fields {
		parts = append(parts, k+"="+v)
	}
	sort.Strings(parts)
	if got := sha1Hex(strings.Join(parts, "&") + "secret"); sig.Signature != got {
		t.Fatalf("signature = %s does not cover the returned fields (%s)", sig.Signature, got)
	}
	again, err := testSigner.Sign("mandalika-pos/settings", true)
	if err != nil {
		t.Fatal(err)
	}
	if again.Fields["public_id"] == id {
		t.Fatalf("two permits name the same picture %q", id)
	}
}

func TestUploadFoldersAndTheirPermissions(t *testing.T) {
	for folder, perm := range map[string]string{
		"mandalika-pos/products":   "manage_products",
		"mandalika-pos/settings":   "manage_settings",
		"mandalika-pos/outlets":    "manage_outlets",
		"mandalika-pos/warehouses": "manage_inventory",
	} {
		if got, ok := PermissionFor(folder); !ok || got != perm {
			t.Errorf("PermissionFor(%q) = %q, %v, want %q", folder, got, ok, perm)
		}
	}
	want := []string{"manage_inventory", "manage_outlets", "manage_products", "manage_settings"}
	if got := Permissions(); !reflect.DeepEqual(got, want) {
		t.Errorf("Permissions() = %v, want %v", got, want)
	}
	for _, folder := range []string{"", "mandalika-pos", "mandalika-pos/products/", "Mandalika-pos/products", "mandalika-pos/products&a=b"} {
		if perm, ok := PermissionFor(folder); ok {
			t.Errorf("PermissionFor(%q) = %q, want unknown", folder, perm)
		}
		if _, err := testSigner.Sign(folder, false); err == nil {
			t.Errorf("Sign(%q) signed an unknown folder", folder)
		}
	}
}
