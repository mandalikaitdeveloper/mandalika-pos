package ota

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
)

// storageURL begins every address of a file in the public storage.
const storageURL = "https://storage.googleapis.com/"

// InBucket reports whether a release's zip lies in bucket, the only place tablets are sent to.
// A path that could be read as leaving the bucket does not count. With no bucket set, every
// address passes.
func InBucket(url, bucket string) bool {
	if bucket == "" {
		return true
	}
	path, ok := strings.CutPrefix(url, storageURL+bucket+"/")
	return ok && !strings.Contains(path, "..") && !strings.Contains(strings.ToLower(path), "%2e") && !strings.Contains(path, `\`)
}

// ReleaseURL is the one address a release's zip may have: the build and the version are both in
// the path, so two releases never share a file.
func ReleaseURL(bucket, platform string, code int, version string) string {
	return fmt.Sprintf(storageURL+"%s/pos/%s/%d/%s.zip", bucket, platform, code, version)
}

var releaseVersionRe = regexp.MustCompile(`^(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){2}$`)

// ValidReleaseVersion accepts x.y.z only: no "v", no suffix, no leading zeros, at most 5 digits
// per part.
func ValidReleaseVersion(v string) bool { return releaseVersionRe.MatchString(v) }

// Published is one earlier release of the same platform and APK build.
type Published struct {
	Version   string
	Withdrawn bool
}

var (
	ErrVersionUsed      = errors.New("this version was already released for this APK build; use a higher number")
	ErrVersionNotHigher = errors.New("version must be higher than the newest release for this APK build")
)

// CheckNextVersion refuses a version that any earlier release had, withdrawn ones included (a
// tablet never downloads the same name twice), and one that is not higher than every release
// still offered or in the pilot. An old version that cannot be read only counts as used.
func CheckNextVersion(version string, published []Published) error {
	for _, p := range published {
		if p.Version == version {
			return ErrVersionUsed
		}
	}
	next, ok := parseSemver(version)
	for _, p := range published {
		if old, readable := parseSemver(p.Version); !p.Withdrawn && readable && (!ok || compareSemver(next, old) <= 0) {
			return ErrVersionNotHigher
		}
	}
	return nil
}

// Stages of a release, as the release list shows them.
const (
	ReleasePilot     = "pilot"
	ReleaseOpen      = "open"
	ReleaseReplaced  = "replaced"
	ReleaseWithdrawn = "withdrawn"
	// ReleaseUnavailable: the file lies outside this server's bucket, so no tablet is offered it.
	ReleaseUnavailable = "unavailable"
)

// StageRow is what decides a release's stage. TargetCode is the build it is for, NativeCode the
// build it is offered to every tablet of (nil in the pilot and once withdrawn). Rows from before
// the pilot stage have no TargetCode. Unavailable marks a file outside the server's bucket.
type StageRow struct {
	Version                string
	TargetCode, NativeCode *int
	Withdrawn, Unavailable bool
}

// build is the APK build the release is for; nil when it was never offered to anyone.
func (r StageRow) build() *int {
	if r.TargetCode != nil {
		return r.TargetCode
	}
	return r.NativeCode
}

// ReleaseStatuses names the stage of each row; rows are ordered newest first. A release is in the
// pilot only while it is the newest one of its build that tablets can get, and open while it is
// the newest one of its build offered to every tablet.
func ReleaseStatuses(rows []StageRow) []string {
	out := make([]string, len(rows))
	seen, seenOpen := map[int]bool{}, map[int]bool{}
	for i, r := range rows {
		out[i] = ReleaseReplaced
		code := r.build()
		switch {
		case r.Withdrawn:
			out[i] = ReleaseWithdrawn
			continue
		case r.Unavailable:
			out[i] = ReleaseUnavailable
			continue
		case code == nil: // never offered to anyone
			continue
		case r.NativeCode != nil && !seenOpen[*code]:
			out[i], seenOpen[*code] = ReleaseOpen, true
		case r.NativeCode == nil && !seen[*code]:
			out[i] = ReleasePilot
		}
		seen[*code] = true
	}
	return out
}

// OfferedAfterWithdrawal names what is offered once rows[i] is withdrawn, with every other row of
// its version and build: the version every tablet of that build may get, and the one the pilot
// outlet's tablets get. nil when there is none. Rows are ordered newest first.
func OfferedAfterWithdrawal(rows []StageRow, i int) (everyone, pilot *string) {
	code := rows[i].build()
	if code == nil {
		return nil, nil
	}
	for j := range rows {
		r := &rows[j]
		if c := r.build(); r.Withdrawn || r.Unavailable || c == nil || *c != *code || r.Version == rows[i].Version {
			continue
		}
		if pilot == nil {
			pilot = &r.Version
		}
		if r.NativeCode != nil {
			return &r.Version, pilot
		}
	}
	return nil, pilot
}
