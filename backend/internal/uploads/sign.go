// Package uploads brokers signed Cloudinary uploads. The API secret stays
// server-side; the client uploads directly with the returned signature
// (plan §8 — replaces the legacy unsigned preset).
package uploads

import (
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// DefaultFolder is used when the request names no folder.
const DefaultFolder = "mandalika-pos/products"

const allowedFormats = "jpg,png,webp"

// folderPermission lists the folders a permit may name, each with the permission of the page that saves the picture.
var folderPermission = map[string]string{
	DefaultFolder:              "manage_products",
	"mandalika-pos/settings":   "manage_settings",
	"mandalika-pos/outlets":    "manage_outlets",
	"mandalika-pos/warehouses": "manage_inventory",
}

// PermissionFor returns the permission a permit for folder needs; false means the folder is not in use.
func PermissionFor(folder string) (string, bool) {
	perm, ok := folderPermission[folder]
	return perm, ok
}

// Permissions returns every permission that opens at least one folder, sorted.
func Permissions() []string {
	return slices.Sorted(maps.Values(folderPermission))
}

type Signer struct {
	CloudName string
	APIKey    string
	APISecret string
}

type Signature struct {
	Timestamp int64  `json:"timestamp"`
	Signature string `json:"signature"`
	APIKey    string `json:"apiKey"`
	CloudName string `json:"cloudName"`
	Folder    string `json:"folder,omitempty"`
	// Fields is every signed form field, for a page that forwards them all.
	Fields map[string]string `json:"fields,omitempty"`
}

// Sign produces a Cloudinary upload signature for one of the folders in use.
// With onePicture the permit also names a new picture that it cannot overwrite
// and limits the formats; the caller must then send every entry of Fields.
// Without it only folder and timestamp are signed.
func (s *Signer) Sign(folder string, onePicture bool) (Signature, error) {
	if s.APISecret == "" || s.APIKey == "" || s.CloudName == "" {
		return Signature{}, fmt.Errorf("cloudinary not configured")
	}
	if _, ok := PermissionFor(folder); !ok {
		return Signature{}, errors.New("unknown upload folder")
	}
	ts := time.Now().Unix()
	fields := map[string]string{"folder": folder, "timestamp": strconv.FormatInt(ts, 10)}
	if onePicture {
		id, err := uuid.NewRandom()
		if err != nil {
			return Signature{}, err
		}
		fields["public_id"] = id.String()
		fields["overwrite"] = "false"
		fields["allowed_formats"] = allowedFormats
	}
	sig := Signature{
		Timestamp: ts,
		Signature: signFields(fields, s.APISecret),
		APIKey:    s.APIKey,
		CloudName: s.CloudName,
		Folder:    folder,
	}
	if onePicture {
		sig.Fields = fields
	}
	return sig, nil
}

// signFields = hex(sha1( sorted "k=v&..." of the fields + secret )). An "&"
// inside a value is written as %26, so a value cannot read as a further field.
func signFields(fields map[string]string, secret string) string {
	parts := make([]string, 0, len(fields))
	for _, k := range slices.Sorted(maps.Keys(fields)) {
		parts = append(parts, k+"="+strings.ReplaceAll(fields[k], "&", "%26"))
	}
	sum := sha1.Sum([]byte(strings.Join(parts, "&") + secret))
	return hex.EncodeToString(sum[:])
}
