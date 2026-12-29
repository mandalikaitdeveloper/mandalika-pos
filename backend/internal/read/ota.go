package read

import (
	"context"
	"errors"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/ota"
)

// otaReleaseColumns is the select list both release readers share. The last column names the
// versions of the same build that were withdrawn after being published before this release.
const otaReleaseColumns = `r.platform, r.version, r.url, r.checksum, r.size,
	COALESCE(r.target_version_code, r.native_version_code),
	ARRAY(SELECT w.version FROM ota_releases w
	       WHERE w.platform = r.platform AND w.withdrawn_at IS NOT NULL
	         AND COALESCE(w.target_version_code, w.native_version_code) = COALESCE(r.target_version_code, r.native_version_code)
	         AND w.created_at < r.created_at)`

func scanOtaRelease(row pgx.Row) (rel ota.Release, err error) {
	err = row.Scan(&rel.Platform, &rel.Version, &rel.URL, &rel.Checksum, &rel.Size, &rel.NativeVersionCode, &rel.Withdrawn)
	return rel, err
}

// LatestOtaRelease returns the most recently published release that a tablet of this APK build at
// this outlet may get, or (nil, nil) when there is none: one that is open for every tablet, or, at
// the pilot outlet, one still in the pilot. Withdrawn releases, legacy rows without a build and
// files outside bucket never match. outletID is compared as text, so any value is safe.
func (r *Repo) LatestOtaRelease(ctx context.Context, platform string, nativeVersionCode int, outletID, bucket string) (*ota.Release, error) {
	rows, err := r.Pool.Query(ctx,
		`SELECT `+otaReleaseColumns+`
		   FROM ota_releases r
		  WHERE r.platform = $1 AND r.withdrawn_at IS NULL
		    AND (r.native_version_code = $2
		         OR (r.target_version_code = $2
		             AND EXISTS (SELECT 1 FROM ota_settings s WHERE s.pilot_outlet_id::text = $3)))
		  ORDER BY r.created_at DESC, r.id`, platform, nativeVersionCode, outletID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		rel, err := scanOtaRelease(rows)
		if err != nil {
			return nil, err
		}
		if otaInBucket(ctx, rel, bucket) {
			return &rel, nil
		}
	}
	return nil, rows.Err()
}

// otaInBucket is ota.InBucket, with an error in the log for a release that is skipped.
func otaInBucket(ctx context.Context, rel ota.Release, bucket string) bool {
	if ota.InBucket(rel.URL, bucket) {
		return true
	}
	slog.ErrorContext(ctx, "ota release skipped: its file address is outside OTA_BUCKET",
		"platform", rel.Platform, "version", rel.Version, "version_code", rel.NativeVersionCode)
	return false
}

// LatestOtaReleases returns, per native version code, the release LatestOtaRelease would pick for
// platform: at the pilot outlet when pilot is true, everywhere else when it is false.
func (r *Repo) LatestOtaReleases(ctx context.Context, platform string, pilot bool, bucket string) (map[int]ota.Release, error) {
	rows, err := r.Pool.Query(ctx,
		`SELECT `+otaReleaseColumns+`
		   FROM ota_releases r
		  WHERE r.platform = $1 AND r.withdrawn_at IS NULL
		    AND (r.native_version_code IS NOT NULL OR ($2::bool AND r.target_version_code IS NOT NULL))
		  ORDER BY r.created_at DESC, r.id`, platform, pilot)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int]ota.Release{}
	for rows.Next() {
		rel, err := scanOtaRelease(rows)
		if err != nil {
			return nil, err
		}
		if _, done := out[rel.NativeVersionCode]; !done && otaInBucket(ctx, rel, bucket) {
			out[rel.NativeVersionCode] = rel
		}
	}
	return out, rows.Err()
}

// WithdrawnOtaVersions returns every withdrawn version of platform, per native version code.
func (r *Repo) WithdrawnOtaVersions(ctx context.Context, platform string) (map[int][]string, error) {
	rows, err := r.Pool.Query(ctx,
		`SELECT COALESCE(target_version_code, native_version_code), array_agg(version)
		   FROM ota_releases
		  WHERE platform = $1 AND withdrawn_at IS NOT NULL
		    AND COALESCE(target_version_code, native_version_code) IS NOT NULL
		  GROUP BY 1`, platform)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int][]string{}
	for rows.Next() {
		var code int
		var versions []string
		if err := rows.Scan(&code, &versions); err != nil {
			return nil, err
		}
		out[code] = versions
	}
	return out, rows.Err()
}

// OtaPilotOutlet returns the outlet whose tablets get a new release first; both nil when none is
// chosen.
func (r *Repo) OtaPilotOutlet(ctx context.Context) (id, name *string, err error) {
	err = r.Pool.QueryRow(ctx,
		`SELECT o.id::text, o.name FROM ota_settings s JOIN outlets o ON o.id = s.pilot_outlet_id`).Scan(&id, &name)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil, nil
	}
	return id, name, err
}

// OtaReleaseRow is one release as the admin list shows it. A nil value is not known.
type OtaReleaseRow struct {
	ID, Version, Checksum string
	// Status is one of the ota.Release* stages. NextOpen and NextPilot are what is offered once
	// this release is withdrawn, to every tablet of its build and to the pilot outlet's.
	Status                 string
	NextOpen, NextPilot    *string
	TargetCode, NativeCode *int
	ReleaseType, CommitSHA *string
	Size                   int64
	CreatedAt              time.Time
	CreatedByName          *string
	OpenedAt               *time.Time
	OpenedByName           *string
	WithdrawnAt            *time.Time
	WithdrawnByName        *string
}

// otaListed is how many releases the admin list shows, besides the ones still offered.
const otaListed = 50

// OtaReleaseList returns the newest 50 tablet releases, newest first, and for each APK build its
// open and pilot release, however old: a release that is still offered must stay in the list,
// where it can be withdrawn. Releases with a file outside bucket are offered to no tablet.
func (r *Repo) OtaReleaseList(ctx context.Context, bucket string) ([]OtaReleaseRow, error) {
	rows, err := r.Pool.Query(ctx,
		`SELECT r.id::text, r.version, r.checksum, r.target_version_code, r.native_version_code,
		        r.release_type, r.commit_sha, r.size, r.created_at, c.display_name,
		        r.opened_at, op.display_name, r.withdrawn_at, w.display_name, r.url
		   FROM ota_releases r
		   LEFT JOIN users c ON c.id = r.created_by
		   LEFT JOIN users op ON op.id = r.opened_by
		   LEFT JOIN users w ON w.id = r.withdrawn_by
		  WHERE r.platform = 'android'
		  ORDER BY r.created_at DESC, r.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	all, stages := []OtaReleaseRow{}, []ota.StageRow{}
	for rows.Next() {
		var o OtaReleaseRow
		var url string
		if err := rows.Scan(&o.ID, &o.Version, &o.Checksum, &o.TargetCode, &o.NativeCode,
			&o.ReleaseType, &o.CommitSHA, &o.Size, &o.CreatedAt, &o.CreatedByName,
			&o.OpenedAt, &o.OpenedByName, &o.WithdrawnAt, &o.WithdrawnByName, &url); err != nil {
			return nil, err
		}
		all = append(all, o)
		stages = append(stages, ota.StageRow{Version: o.Version, TargetCode: o.TargetCode, NativeCode: o.NativeCode,
			Withdrawn: o.WithdrawnAt != nil, Unavailable: !ota.InBucket(url, bucket)})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	out := []OtaReleaseRow{}
	for i, status := range ota.ReleaseStatuses(stages) {
		if i >= otaListed && status != ota.ReleaseOpen && status != ota.ReleasePilot {
			continue
		}
		o := all[i]
		o.Status = status
		o.NextOpen, o.NextPilot = ota.OfferedAfterWithdrawal(stages, i)
		out = append(out, o)
	}
	return out, nil
}
