package config

import (
	"strings"
	"testing"
)

func TestOTABucket(t *testing.T) {
	const stagingLink = "https://mandalika-pos-staging-538849926142.asia-southeast2.run.app"
	staging := func(c *Config) { c.AppEnv, c.appEnvSet, c.PublicLinkBaseURL = AppEnvStaging, true, stagingLink }
	tests := []struct {
		name, raw, wantErr string
		mutate             func(*Config)
	}{
		{"blank still starts", "", "", nil},
		{"blank still starts on staging", "  ", "", staging},
		{"production's bucket on production", " mandalika-pos-ota ", "", nil},
		{"a staging bucket on staging", "mandalika-pos-ota-staging", "", staging},
		{"another brand's bucket", "flamboyan_pos_ota", "", nil},
		{"upper case", "Mandalika-pos-ota", "OTA_BUCKET must be a bucket name", nil},
		{"an address instead of a name", "gs://mandalika-pos-ota", "OTA_BUCKET must be a bucket name", nil},
		{"a path", "mandalika-pos-ota/pos", "OTA_BUCKET must be a bucket name", nil},
		{"too short", "ab", "OTA_BUCKET must be a bucket name", nil},
		{"staging with production's bucket", "mandalika-pos-ota", "APP_ENV=staging needs its own OTA_BUCKET", staging},
		{"production with a staging bucket", "mandalika-pos-ota-staging", "names a staging bucket", nil},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			// A valid production config, so a refusal here is about the bucket only.
			c := base("production")
			if tt.mutate != nil {
				tt.mutate(c)
			}
			c.OTABucket, c.otaBucketBad = parseOTABucket(tt.raw)
			err := c.Validate()
			switch {
			case tt.wantErr == "" && err != nil:
				t.Fatalf("want nil, got %v", err)
			case tt.wantErr == "" && c.OTABucket != strings.TrimSpace(tt.raw):
				t.Fatalf("bucket %q", c.OTABucket)
			case tt.wantErr != "" && (err == nil || !strings.Contains(err.Error(), tt.wantErr)):
				t.Fatalf("want error containing %q, got %v", tt.wantErr, err)
			}
		})
	}
}

func TestLoadOTABucket(t *testing.T) {
	t.Setenv("OTA_BUCKET", " some-bucket ")
	if got := Load().OTABucket; got != "some-bucket" {
		t.Fatalf("OTABucket %q", got)
	}
}
