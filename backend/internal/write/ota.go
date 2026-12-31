package write

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"github.com/mandalika/pos-backend/internal/apperr"
	"github.com/mandalika/pos-backend/internal/changelog"
	"github.com/mandalika/pos-backend/internal/ota"
)

// otaReleaseLock serialises the writes to ota_releases, so the version and stage rules are
// checked against what is really stored (pg_advisory_xact_lock key, "otaRELS1").
const otaReleaseLock int64 = 0x6f746152454c5331

var (
	errOtaReleaseNotFound  = apperr.New(apperr.NotFound, "Rilis tidak ditemukan.")
	errOtaReleaseWithdrawn = apperr.New(apperr.Conflict, "Rilis ini sudah ditarik.")
	errOtaReleaseNotNewest = apperr.New(apperr.Conflict, "Sudah ada rilis yang lebih baru untuk APK ini.")
	errOtaReleaseNoBuild   = apperr.New(apperr.Conflict, "Rilis ini tidak bisa dibuka.")
	errOtaReleaseOutside   = apperr.New(apperr.Conflict, "Berkas rilis ini berada di luar penyimpanan server, jadi tidak bisa dibuka.")
	errOtaOutletNotFound   = apperr.New(apperr.NotFound, "Outlet tidak ditemukan.")
	errOtaOutletInactive   = apperr.New(apperr.Conflict, "Outlet ini tidak aktif.")
)

// otaTx runs fn in a transaction that holds the release lock.
func (r *Repo) otaTx(ctx context.Context, fn func(pgx.Tx) error) error {
	t, err := r.Pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer t.Rollback(ctx)
	if _, err := t.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, otaReleaseLock); err != nil {
		return err
	}
	if err := fn(t); err != nil {
		return err
	}
	return t.Commit(ctx)
}

// PublishOtaRelease records a newly published release in the pilot stage and returns its id. It
// returns ota.ErrVersionUsed or ota.ErrVersionNotHigher when the version may not follow the
// releases already made for the same APK build.
func (r *Repo) PublishOtaRelease(ctx context.Context, in ota.Release, createdBy string) (string, error) {
	var id string
	err := r.otaTx(ctx, func(t pgx.Tx) error {
		rows, err := t.Query(ctx,
			`SELECT version, withdrawn_at IS NOT NULL FROM ota_releases
			  WHERE platform = $1 AND COALESCE(target_version_code, native_version_code) = $2`,
			in.Platform, in.NativeVersionCode)
		if err != nil {
			return err
		}
		published, err := pgx.CollectRows(rows, pgx.RowToStructByPos[ota.Published])
		if err != nil {
			return err
		}
		if err := ota.CheckNextVersion(in.Version, published); err != nil {
			return err
		}
		// native_version_code stays NULL until the release is opened. created_at is the time inside
		// the lock, not the transaction's start, so "newest" follows the order of publishing.
		return t.QueryRow(ctx,
			`INSERT INTO ota_releases (platform, version, url, checksum, size, target_version_code, commit_sha, release_type, created_by, created_at)
			 VALUES ($1,$2,$3,$4,$5,$6,$7,NULLIF($8,''),$9,clock_timestamp()) RETURNING id`,
			in.Platform, in.Version, in.URL, in.Checksum, in.Size, in.NativeVersionCode, in.CommitSHA, in.ReleaseType, nullUUID(createdBy)).Scan(&id)
	})
	return id, err
}

// OpenOtaRelease offers a release to every tablet of its APK build. Only the newest release of a
// build that tablets can get can be opened: a withdrawn one and one with a file outside bucket do not
// count. Opening an open one changes nothing.
func (r *Repo) OpenOtaRelease(ctx context.Context, id, userID, bucket string) error {
	if _, err := uuid.Parse(id); err != nil {
		return errOtaReleaseNotFound
	}
	return r.otaTx(ctx, func(t pgx.Tx) error {
		var platform, url string
		var target, native *int
		var withdrawnAt *time.Time
		var createdAt time.Time
		err := t.QueryRow(ctx,
			`SELECT platform, url, target_version_code, native_version_code, withdrawn_at, created_at
			   FROM ota_releases WHERE id = $1`, id).Scan(&platform, &url, &target, &native, &withdrawnAt, &createdAt)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			return errOtaReleaseNotFound
		case err != nil:
			return err
		case withdrawnAt != nil:
			return errOtaReleaseWithdrawn
		case !ota.InBucket(url, bucket):
			return errOtaReleaseOutside
		case native != nil:
			return nil
		case target == nil:
			return errOtaReleaseNoBuild
		}
		rows, err := t.Query(ctx,
			`SELECT url FROM ota_releases
			  WHERE platform = $1 AND COALESCE(target_version_code, native_version_code) = $2
			    AND withdrawn_at IS NULL AND created_at > $3`, platform, *target, createdAt)
		if err != nil {
			return err
		}
		newer, err := pgx.CollectRows(rows, pgx.RowTo[string])
		if err != nil {
			return err
		}
		if slices.ContainsFunc(newer, func(u string) bool { return ota.InBucket(u, bucket) }) {
			return errOtaReleaseNotNewest
		}
		_, err = t.Exec(ctx,
			`UPDATE ota_releases SET native_version_code = target_version_code, opened_at = now(), opened_by = $2
			  WHERE id = $1`, id, nullUUID(userID))
		return err
	})
}

// WithdrawOtaRelease stops offering a release. It takes every row with the same platform, build
// and version along, so an older duplicate cannot keep the version alive. Withdrawing a withdrawn
// release changes nothing.
func (r *Repo) WithdrawOtaRelease(ctx context.Context, id, userID string) error {
	if _, err := uuid.Parse(id); err != nil {
		return errOtaReleaseNotFound
	}
	return r.otaTx(ctx, func(t pgx.Tx) error {
		var platform, version string
		var build *int
		err := t.QueryRow(ctx,
			`SELECT platform, version, COALESCE(target_version_code, native_version_code)
			   FROM ota_releases WHERE id = $1`, id).Scan(&platform, &version, &build)
		if errors.Is(err, pgx.ErrNoRows) {
			return errOtaReleaseNotFound
		}
		if err != nil {
			return err
		}
		_, err = t.Exec(ctx,
			`UPDATE ota_releases
			    SET target_version_code = COALESCE(target_version_code, native_version_code),
			        native_version_code = NULL, withdrawn_at = now(), withdrawn_by = $4
			  WHERE platform = $1 AND COALESCE(target_version_code, native_version_code) IS NOT DISTINCT FROM $2
			    AND version = $3 AND withdrawn_at IS NULL`, platform, build, version, nullUUID(userID))
		return err
	})
}

// SetOtaPilotOutlet chooses the outlet whose tablets get a new release first.
func (r *Repo) SetOtaPilotOutlet(ctx context.Context, outletID, userID string) error {
	if _, err := uuid.Parse(outletID); err != nil {
		return errOtaOutletNotFound
	}
	return r.otaTx(ctx, func(t pgx.Tx) error {
		logged, err := changelog.Begin(ctx, t, changelog.OtaPilot, "")
		if err != nil {
			return err
		}
		var active bool
		err = t.QueryRow(ctx, `SELECT is_active FROM outlets WHERE id = $1`, outletID).Scan(&active)
		switch {
		case errors.Is(err, pgx.ErrNoRows):
			return errOtaOutletNotFound
		case err != nil:
			return err
		case !active:
			return errOtaOutletInactive
		}
		_, err = t.Exec(ctx,
			`INSERT INTO ota_settings (id, pilot_outlet_id, updated_at, updated_by) VALUES (1, $1, now(), $2)
			 ON CONFLICT (id) DO UPDATE SET pilot_outlet_id = $1, updated_at = now(), updated_by = $2`,
			outletID, nullUUID(userID))
		if err != nil {
			return err
		}
		return logged.Done(ctx, t)
	})
}
