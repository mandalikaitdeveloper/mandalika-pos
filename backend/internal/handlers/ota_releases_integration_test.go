package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/go-chi/chi/v5"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/apperr"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/coverage"
	"github.com/mandalika/pos-backend/internal/ota"
	"github.com/mandalika/pos-backend/internal/read"
	"github.com/mandalika/pos-backend/internal/write"
)

// TestOtaReleasesPostgres: a published tablet update reaches only the pilot outlet until an admin
// opens it, a server from before the pilot stage never offers it, and a withdrawn one stops being
// offered without blocking later releases.
func TestOtaReleasesPostgres(t *testing.T) {
	pool, ctx := gatePool(t, "OTR", 26506)
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	count := func(sql string, args ...any) int {
		t.Helper()
		var n int
		if err := pool.QueryRow(ctx, sql, args...).Scan(&n); err != nil {
			t.Fatalf("%s: %v", sql, err)
		}
		return n
	}

	const (
		admin   = "00000000-0000-4000-8000-000000000a01"
		pilot   = "00000000-0000-4000-8000-000000000b01"
		other   = "00000000-0000-4000-8000-000000000b02"
		closed  = "00000000-0000-4000-8000-000000000b03"
		unknown = "00000000-0000-4000-8000-000000000bff"
	)
	exec(`INSERT INTO outlets(id,name) VALUES($1,'Outlet Uji'),($2,'Outlet Lain')`, pilot, other)
	exec(`INSERT INTO outlets(id,name,is_active) VALUES($1,'Outlet Tutup',false)`, closed)
	exec(`INSERT INTO users(id,email,password_hash,display_name,role) VALUES($1,'ota@example.invalid','not-a-login-hash','Admin Rilis','admin')`, admin)

	wr, rd := write.New(pool), read.New(pool)
	h := New(rd, nil, nil, wr, nil, nil, nil)

	reset := func() {
		t.Helper()
		exec(`DELETE FROM ota_releases`)
		if err := wr.SetOtaPilotOutlet(ctx, pilot, admin); err != nil {
			t.Fatal(err)
		}
	}
	release := func(version string, build int) ota.Release {
		return ota.Release{Platform: "android", Version: version, URL: "https://example.invalid/" + version + ".zip",
			Checksum: strings.Repeat("a", 64), Size: 10, NativeVersionCode: build,
			CommitSHA: strings.Repeat("b", 40), ReleaseType: "test"}
	}
	publish := func(version string, build int) string {
		t.Helper()
		id, err := wr.PublishOtaRelease(ctx, release(version, build), admin)
		if err != nil {
			t.Fatalf("publish %s: %v", version, err)
		}
		return id
	}
	open := func(id string) {
		t.Helper()
		if err := wr.OpenOtaRelease(ctx, id, admin, ""); err != nil {
			t.Fatalf("open: %v", err)
		}
	}
	withdraw := func(id string) {
		t.Helper()
		if err := wr.WithdrawOtaRelease(ctx, id, admin); err != nil {
			t.Fatalf("withdraw: %v", err)
		}
	}
	// check is the public update check of a tablet on the APK's own bundle, or on a named version.
	checkBuild := func(customID, version string, build int) string {
		t.Helper()
		body, _ := json.Marshal(map[string]any{"platform": "android", "version_name": version,
			"version_build": "2.1", "version_code": strconv.Itoa(build), "custom_id": customID})
		rec := httptest.NewRecorder()
		h.OtaCheck(rec, httptest.NewRequest(http.MethodPost, "/api/v1/ota/check", strings.NewReader(string(body))))
		var out ota.CheckResponse
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
			t.Fatalf("check %q: %d %s", customID, rec.Code, rec.Body.String())
		}
		if out.URL == "" {
			return ""
		}
		return out.Version
	}
	checkFrom := func(customID, version string) string { t.Helper(); return checkBuild(customID, version, 14) }
	check := func(customID string) string { t.Helper(); return checkFrom(customID, "builtin") }
	expect := func(label, got, want string) {
		t.Helper()
		if got != want {
			t.Errorf("%s: offered %q, want %q", label, got, want)
		}
	}
	statuses := func() (out []string) {
		t.Helper()
		rows, err := rd.OtaReleaseList(ctx, "")
		if err != nil {
			t.Fatal(err)
		}
		for _, r := range rows {
			out = append(out, r.Version+":"+r.Status)
		}
		return out
	}
	code := func(err error) apperr.Code {
		var c apperr.Coded
		if errors.As(err, &c) {
			return c.ErrorCode()
		}
		return ""
	}

	t.Run("pilot_reaches_only_the_pilot_outlet", func(t *testing.T) {
		reset()
		open(publish("2.30.0", 14))
		publish("2.31.0", 14)
		expect("pilot outlet", check(pilot), "2.31.0")
		expect("pilot outlet, upper case", check(strings.ToUpper(pilot)), "2.31.0")
		expect("another outlet", check(other), "2.30.0")
		expect("no outlet", check(""), "2.30.0")
		expect("not an id", check("abc"), "2.30.0")
		exec(`UPDATE ota_settings SET pilot_outlet_id = NULL`)
		expect("no pilot outlet chosen", check(pilot), "2.30.0")
		expect("no pilot outlet chosen, no outlet sent", check(""), "2.30.0")
	})

	t.Run("previous_server_never_offers_pilot_or_withdrawn", func(t *testing.T) {
		reset()
		open(publish("2.30.0", 14))
		publish("2.31.0", 14)
		bad := publish("2.32.0", 14)
		open(bad)
		withdraw(bad)
		publish("2.33.0", 14)
		// The read of the server before the pilot stage, word for word.
		var rel ota.Release
		err := pool.QueryRow(ctx,
			`SELECT platform, version, url, checksum, size, native_version_code
		   FROM ota_releases WHERE platform=$1 AND native_version_code=$2
		  ORDER BY created_at DESC LIMIT 1`, "android", 14).
			Scan(&rel.Platform, &rel.Version, &rel.URL, &rel.Checksum, &rel.Size, &rel.NativeVersionCode)
		if err != nil || rel.Version != "2.30.0" {
			t.Fatalf("the previous server offers %q, %v; want 2.30.0", rel.Version, err)
		}
	})

	t.Run("open_reaches_everyone", func(t *testing.T) {
		reset()
		open(publish("2.30.0", 14))
		id := publish("2.31.0", 14)
		open(id)
		for _, customID := range []string{pilot, other, ""} {
			expect("after opening "+customID, check(customID), "2.31.0")
		}
		var before, after string
		const stamp = `SELECT native_version_code::text || ' ' || opened_at::text || ' ' || opened_by::text FROM ota_releases WHERE id=$1`
		if err := pool.QueryRow(ctx, stamp, id).Scan(&before); err != nil {
			t.Fatal(err)
		}
		open(id)
		if err := pool.QueryRow(ctx, stamp, id).Scan(&after); err != nil || after != before {
			t.Errorf("a second open changed %q to %q (%v)", before, after, err)
		}
	})

	t.Run("withdraw_restores_the_previous_release", func(t *testing.T) {
		reset()
		open(publish("2.30.0", 14))
		bad := publish("99.0.0", 14)
		open(bad)
		rows, err := rd.OtaReleaseList(ctx, "")
		if err != nil || rows[0].NextOpen == nil || *rows[0].NextOpen != "2.30.0" || rows[0].NextPilot == nil || *rows[0].NextPilot != "2.30.0" {
			t.Fatalf("what comes back: %+v %v", rows, err)
		}
		withdraw(bad)
		withdraw(bad) // already withdrawn: no change, no error
		expect("after withdrawing", check(other), "2.30.0")
		expect("a tablet on the withdrawn version, only an older release open", checkFrom(other, "99.0.0"), "")
		if _, err := wr.PublishOtaRelease(ctx, release("99.0.0", 14), admin); !errors.Is(err, ota.ErrVersionUsed) {
			t.Errorf("publishing the withdrawn number again: %v", err)
		}
		if _, err := wr.PublishOtaRelease(ctx, release("2.29.0", 14), admin); !errors.Is(err, ota.ErrVersionNotHigher) {
			t.Errorf("publishing a number below the live one: %v", err)
		}
		open(publish("2.31.0", 14))
		expect("a tablet on the withdrawn version", checkFrom(other, "99.0.0"), "2.31.0")
		expect("a tablet on a version nobody withdrew", checkFrom(other, "98.0.0"), "")
		if err := wr.OpenOtaRelease(ctx, bad, admin, ""); code(err) != apperr.Conflict {
			t.Errorf("opening a withdrawn release: %v", err)
		}
	})

	t.Run("withdrawn_pilot_is_not_offered", func(t *testing.T) {
		reset()
		open(publish("2.30.0", 14))
		withdraw(publish("2.31.0", 14))
		expect("pilot outlet", check(pilot), "2.30.0")
	})

	t.Run("builds_are_apart", func(t *testing.T) {
		reset()
		on14 := publish("2.30.0", 14)
		on15 := publish("2.30.0", 15) // the same number for another APK build
		publish("2.31.0", 15)         // a newer release of another build
		open(on14)
		expect("opened build", checkBuild(other, "builtin", 14), "2.30.0")
		expect("the same number on the other build stays in the pilot", checkBuild(other, "builtin", 15), "")
		withdraw(on14)
		expect("withdrawn build", checkBuild(pilot, "builtin", 14), "")
		if n := count(`SELECT count(*) FROM ota_releases WHERE withdrawn_at IS NOT NULL AND id <> $1`, on14); n != 0 {
			t.Errorf("withdrawing on build 14 also withdrew %d rows of another build (%s)", n, on15)
		}

		reset()
		withdraw(publish("50.0.0", 15))
		open(publish("2.31.0", 14))
		expect("a number withdrawn for another build only", checkBuild(other, "50.0.0", 14), "")
	})

	t.Run("older_pilot_opens_once_the_newer_is_withdrawn", func(t *testing.T) {
		reset()
		older := publish("2.30.0", 14)
		withdraw(publish("2.31.0", 14))
		open(older)
		expect("another outlet", check(other), "2.30.0")
	})

	t.Run("newest_is_the_last_to_get_the_lock", func(t *testing.T) {
		reset()
		hold, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Rollback(ctx)
		// The release lock of the write repo.
		if _, err := hold.Exec(ctx, `SELECT pg_advisory_xact_lock($1)`, int64(0x6f746152454c5331)); err != nil {
			t.Fatal(err)
		}
		done := make(chan error, 1)
		go func() {
			_, err := wr.PublishOtaRelease(context.Background(), release("2.31.0", 14), admin)
			done <- err
		}()
		for deadline := time.Now().Add(10 * time.Second); count(`SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND NOT granted`) == 0; {
			if time.Now().After(deadline) {
				t.Fatal("the publish never waited for the release lock")
			}
			time.Sleep(10 * time.Millisecond)
		}
		// Stored while the publish is already waiting, so it is the older of the two.
		if _, err := hold.Exec(ctx, `INSERT INTO ota_releases(platform,version,url,checksum,target_version_code,created_at)
			VALUES('android','2.30.0','u','c',14,clock_timestamp())`); err != nil {
			t.Fatal(err)
		}
		if err := hold.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		if err := <-done; err != nil {
			t.Fatal(err)
		}
		if got := statuses(); !slices.Equal(got, []string{"2.31.0:pilot", "2.30.0:replaced"}) {
			t.Errorf("list %v", got)
		}
	})

	t.Run("list_keeps_releases_still_offered", func(t *testing.T) {
		reset()
		open(publish("2.30.0", 14))
		publish("2.31.0", 14)
		exec(`INSERT INTO ota_releases(platform,version,url,checksum,target_version_code,created_at)
			SELECT 'android', '3.0.'||n, 'u', 'c', 15, clock_timestamp() + n * interval '1 millisecond' FROM generate_series(1,55) n`)
		got := statuses()
		if len(got) != 52 || got[0] != "3.0.55:pilot" || !slices.Equal(got[50:], []string{"2.31.0:pilot", "2.30.0:open"}) {
			t.Errorf("list of %d rows: %v", len(got), got)
		}
	})

	t.Run("withdraw_covers_old_duplicates", func(t *testing.T) {
		reset()
		var first string
		if err := pool.QueryRow(ctx, `INSERT INTO ota_releases(platform,version,url,checksum,native_version_code,created_at)
			VALUES('android','2.20.0','u','c',14, now() - interval '2 days') RETURNING id::text`).Scan(&first); err != nil {
			t.Fatal(err)
		}
		exec(`INSERT INTO ota_releases(platform,version,url,checksum,native_version_code,created_at)
			VALUES('android','2.20.0','u','c',14, now() - interval '1 day')`)
		withdraw(first)
		expect("after withdrawing one of two", check(other), "")
		if n := count(`SELECT count(*) FROM ota_releases WHERE withdrawn_at IS NOT NULL AND native_version_code IS NULL AND target_version_code = 14`); n != 2 {
			t.Errorf("withdrawn rows %d, want 2", n)
		}
	})

	t.Run("concurrent_publish_same_version", func(t *testing.T) {
		reset()
		// Inserts wait until every publisher has started, so without the release lock all of them
		// would read the empty table first.
		hold, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer hold.Rollback(ctx)
		if _, err := hold.Exec(ctx, `LOCK TABLE ota_releases IN SHARE MODE`); err != nil {
			t.Fatal(err)
		}
		errs := make([]error, 8)
		var wg sync.WaitGroup
		for i := range errs {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, errs[i] = wr.PublishOtaRelease(context.Background(), release("2.40.0", 14), admin)
			}()
		}
		time.Sleep(500 * time.Millisecond)
		if err := hold.Commit(ctx); err != nil {
			t.Fatal(err)
		}
		wg.Wait()
		ok := 0
		for _, err := range errs {
			switch {
			case err == nil:
				ok++
			case !errors.Is(err, ota.ErrVersionUsed):
				t.Errorf("publish: %v", err)
			}
		}
		if n := count(`SELECT count(*) FROM ota_releases`); ok != 1 || n != 1 {
			t.Errorf("published %d times, %d rows", ok, n)
		}
	})

	t.Run("rows_from_before", func(t *testing.T) {
		reset()
		exec(`INSERT INTO ota_releases(platform,version,url,checksum,native_version_code) VALUES('android','2.10.0','u','c',14)`)
		expect("old row, no outlet", check(""), "2.10.0")
		expect("old row, pilot outlet", check(pilot), "2.10.0")
		if got := statuses(); !slices.Equal(got, []string{"2.10.0:open"}) {
			t.Errorf("list %v", got)
		}
		rows, err := rd.OtaReleaseList(ctx, "")
		if err != nil || len(rows) != 1 || rows[0].ReleaseType != nil || rows[0].CommitSHA != nil || rows[0].CreatedByName != nil {
			t.Errorf("an old row's unknown values must stay null: %+v %v", rows, err)
		}
	})

	t.Run("newest_pilot_only_can_be_opened", func(t *testing.T) {
		reset()
		older := publish("2.30.0", 14)
		newer := publish("2.31.0", 14)
		if err := wr.OpenOtaRelease(ctx, older, admin, ""); code(err) != apperr.Conflict {
			t.Errorf("opening the older pilot: %v", err)
		}
		open(newer)
		if got := statuses(); !slices.Equal(got, []string{"2.31.0:open", "2.30.0:replaced"}) {
			t.Errorf("list %v", got)
		}
		for _, id := range []string{unknown, "not-an-id"} {
			if err := wr.OpenOtaRelease(ctx, id, admin, ""); code(err) != apperr.NotFound {
				t.Errorf("open %q: %v", id, err)
			}
			if err := wr.WithdrawOtaRelease(ctx, id, admin); code(err) != apperr.NotFound {
				t.Errorf("withdraw %q: %v", id, err)
			}
		}
		rows, err := rd.OtaReleaseList(ctx, "")
		if err != nil || len(rows) != 2 || rows[0].OpenedByName == nil || *rows[0].OpenedByName != "Admin Rilis" ||
			rows[0].CreatedByName == nil || rows[0].ReleaseType == nil || *rows[0].ReleaseType != "test" ||
			rows[0].CommitSHA == nil || *rows[0].CommitSHA != strings.Repeat("b", 40) {
			t.Errorf("list rows: %+v %v", rows, err)
		}
		withdraw(newer)
		rows, err = rd.OtaReleaseList(ctx, "")
		if err != nil || rows[0].WithdrawnByName == nil || *rows[0].WithdrawnByName != "Admin Rilis" {
			t.Errorf("who withdrew: %+v %v", rows, err)
		}
	})

	t.Run("pilot_outlet_choice", func(t *testing.T) {
		reset()
		for id, want := range map[string]apperr.Code{unknown: apperr.NotFound, "not-an-id": apperr.NotFound, closed: apperr.Conflict} {
			if err := wr.SetOtaPilotOutlet(ctx, id, admin); code(err) != want {
				t.Errorf("pilot outlet %q: %v", id, err)
			}
		}
		if err := wr.SetOtaPilotOutlet(ctx, other, admin); err != nil {
			t.Fatal(err)
		}
		id, name, err := rd.OtaPilotOutlet(ctx)
		if err != nil || id == nil || *id != other || name == nil || *name != "Outlet Lain" {
			t.Errorf("pilot outlet read back: %v %v %v", id, name, err)
		}
	})

	t.Run("pilot_outlet_default", func(t *testing.T) {
		sql, err := os.ReadFile("../db/migrations/0124_ota_pilot_releases.sql")
		if err != nil {
			t.Fatal(err)
		}
		_, insert, found := strings.Cut(string(sql), "INSERT INTO ota_settings")
		if !found {
			t.Fatal("the migration's pilot outlet INSERT is gone")
		}
		insert = "INSERT INTO ota_settings" + insert
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		defer tx.Rollback(ctx)
		picked := func() string {
			t.Helper()
			if _, err := tx.Exec(ctx, `DELETE FROM ota_settings`); err != nil {
				t.Fatal(err)
			}
			if _, err := tx.Exec(ctx, insert); err != nil {
				t.Fatal(err)
			}
			var id *string
			if err := tx.QueryRow(ctx, `SELECT pilot_outlet_id::text FROM ota_settings`).Scan(&id); err != nil {
				t.Fatal(err)
			}
			if id == nil {
				return ""
			}
			return *id
		}
		addOutlet := func(n int, name string, code, slug any, active bool) string {
			t.Helper()
			id := fmt.Sprintf("00000000-0000-4000-8000-0000000c%04d", n)
			if _, err := tx.Exec(ctx, `INSERT INTO outlets(id,name,code,erp_slug,is_active) VALUES($1,$2,$3,$4,$5)`, id, name, code, slug, active); err != nil {
				t.Fatal(err)
			}
			return id
		}
		// Neither a closed outlet nor a name that only contains the letters counts.
		addOutlet(1, "Gerai BSD lama", nil, nil, false)
		addOutlet(2, "Gerai BSDX", nil, nil, true)
		if got := picked(); got != "" {
			t.Errorf("no matching outlet: picked %s", got)
		}
		for n, o := range []struct {
			name       string
			code, slug any
		}{{"Gerai Satu", " bsd ", nil}, {"Gerai Dua", nil, "BSD"}, {"Mandalika Bsd City", nil, nil}} {
			id := addOutlet(10+n, o.name, o.code, o.slug, true)
			if got := picked(); got != id {
				t.Errorf("one match by %v/%v/%q: picked %q, want %s", o.code, o.slug, o.name, got, id)
			}
			if _, err := tx.Exec(ctx, `UPDATE outlets SET is_active=false WHERE id=$1`, id); err != nil {
				t.Fatal(err)
			}
		}
		addOutlet(20, "BSD Timur", nil, nil, true)
		addOutlet(21, "BSD Barat", nil, nil, true)
		if got := picked(); got != "" {
			t.Errorf("two matching outlets: picked %s", got)
		}
	})

	t.Run("tablet_list_per_outlet", func(t *testing.T) {
		reset()
		open(publish("2.30.0", 14))
		publish("2.31.0", 14)
		exec(`DELETE FROM pos_devices`)
		exec(`INSERT INTO pos_devices(device_id,outlet_id,code,last_seen_at,app_version,native_version_code,version_seen_at) VALUES
			('00000000-0000-4000-8000-0000000000d1',$1,'P1',now(),'2.30.0',14,now()),
			('00000000-0000-4000-8000-0000000000d2',$2,'L1',now(),'2.30.0',14,now())`, pilot, other)
		list := func() map[string]string {
			t.Helper()
			c := context.WithValue(ctx, auth.CtxRole, "admin")
			c = context.WithValue(c, auth.CtxCoverage, coverage.Coverage{All: true})
			rec := httptest.NewRecorder()
			h.ListPOSDevices(rec, httptest.NewRequest(http.MethodGet, "/pos/devices", nil).WithContext(c))
			var out api.PosDeviceListResponse
			if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &out) != nil {
				t.Fatalf("list: %d %s", rec.Code, rec.Body.String())
			}
			got := map[string]string{}
			for _, d := range out.Data.Devices {
				got[d.Code] = string(d.Status)
			}
			if r := out.Data.Summary.Releases; len(r) != 1 || r[0].Version != "2.30.0" || r[0].NativeVersionCode != 14 {
				t.Errorf("summary names %+v, want the release open for everyone", r)
			}
			return got
		}
		if got := list(); got["P1"] != "behind" || got["L1"] != "up_to_date" {
			t.Errorf("same version on two tablets: %v", got)
		}
		withdraw(publish("2.32.0", 14))
		publish("2.33.0", 14)
		if got := list(); got["P1"] != "behind" || got["L1"] != "up_to_date" {
			t.Errorf("a replacement pilot: %v", got)
		}
		exec(`DELETE FROM ota_releases WHERE version <> '2.30.0'`)
		withdraw(publish("2.31.0", 14))
		if got := list(); got["P1"] != "up_to_date" || got["L1"] != "up_to_date" {
			t.Errorf("a withdrawn pilot: %v", got)
		}
		bad := publish("99.0.0", 14)
		open(bad)
		withdraw(bad)
		exec(`UPDATE pos_devices SET app_version='99.0.0' WHERE code='L1'`)
		if got := list(); got["P1"] != "up_to_date" || got["L1"] != "behind" {
			t.Errorf("a tablet on a withdrawn release: %v", got)
		}
		publish("3.0.0", 15)
		if got := list(); got["P1"] != "needs_apk" || got["L1"] != "behind" {
			t.Errorf("a pilot for a new APK: %v", got)
		}
	})

	t.Run("only_files_in_the_bucket_are_offered", func(t *testing.T) {
		reset()
		h.SetOtaBucket("test-ota-bucket")
		defer h.SetOtaBucket("")
		var logs bytes.Buffer
		before := slog.Default()
		slog.SetDefault(slog.New(slog.NewTextHandler(&logs, nil)))
		defer slog.SetDefault(before)

		// The path without a build number is the one older releases were stored with.
		inside := publish("2.30.0", 14)
		open(inside)
		exec(`UPDATE ota_releases SET url='https://storage.googleapis.com/test-ota-bucket/pos/android/2.30.0.zip' WHERE id=$1`, inside)
		outside := publish("2.31.0", 14) // stored with an address outside the bucket
		open(outside)
		publish("2.32.0", 14) // the same, still in the pilot

		expect("pilot outlet", check(pilot), "2.30.0")
		expect("another outlet", check(other), "2.30.0")
		if got := logs.String(); !strings.Contains(got, "level=ERROR") || !strings.Contains(got, "version=2.31.0") {
			t.Errorf("a skipped release is not logged as an error: %s", got)
		}
		for _, atPilot := range []bool{false, true} {
			got, err := rd.LatestOtaReleases(ctx, "android", atPilot, "test-ota-bucket")
			if err != nil || got[14].Version != "2.30.0" {
				t.Errorf("tablet list, pilot=%v: %+v, %v; want 2.30.0", atPilot, got, err)
			}
		}
		// The Backoffice's tablet list does not call a tablet behind because of a skipped release.
		exec(`DELETE FROM pos_devices`)
		exec(`INSERT INTO pos_devices(device_id,outlet_id,code,last_seen_at,app_version,native_version_code,version_seen_at) VALUES
			('00000000-0000-4000-8000-0000000000d1',$1,'P1',now(),'2.30.0',14,now()),
			('00000000-0000-4000-8000-0000000000d2',$2,'L1',now(),'2.30.0',14,now())`, pilot, other)
		c := context.WithValue(ctx, auth.CtxRole, "admin")
		c = context.WithValue(c, auth.CtxCoverage, coverage.Coverage{All: true})
		rec := httptest.NewRecorder()
		h.ListPOSDevices(rec, httptest.NewRequest(http.MethodGet, "/pos/devices", nil).WithContext(c))
		var list api.PosDeviceListResponse
		if rec.Code != http.StatusOK || json.Unmarshal(rec.Body.Bytes(), &list) != nil || len(list.Data.Devices) != 2 {
			t.Fatalf("tablet list: %d %s", rec.Code, rec.Body.String())
		}
		for _, d := range list.Data.Devices {
			if d.Status != api.UpToDate {
				t.Errorf("tablet %s is %s, want up_to_date", d.Code, d.Status)
			}
		}

		// The release list says the same: the newest file outside the bucket replaces nothing.
		rows, err := rd.OtaReleaseList(ctx, "test-ota-bucket")
		if err != nil {
			t.Fatal(err)
		}
		var shown []string
		for _, r := range rows {
			shown = append(shown, r.Version+":"+r.Status)
		}
		if want := []string{"2.32.0:unavailable", "2.31.0:unavailable", "2.30.0:open"}; !slices.Equal(shown, want) {
			t.Errorf("release list %v, want %v", shown, want)
		}
		if rows[2].NextOpen != nil || rows[2].NextPilot != nil {
			t.Errorf("a file outside the bucket is named as what comes back: %v %v", rows[2].NextOpen, rows[2].NextPilot)
		}

		exec(`DELETE FROM ota_releases WHERE id=$1`, inside)
		expect("only releases outside the bucket", check(pilot), "")

		h.SetOtaBucket("")
		expect("no bucket set", check(pilot), "2.32.0")
	})

	t.Run("endpoints_answer", func(t *testing.T) {
		reset()
		h.SetOtaBucket("test-ota-bucket")
		router := chi.NewRouter()
		router.Post("/ota/publish", h.OtaPublish)
		router.Get("/ota/releases", h.ListOtaReleases)
		router.Post("/ota/releases/{id}/open", h.OpenOtaRelease)
		router.Post("/ota/releases/{id}/withdraw", h.WithdrawOtaRelease)
		router.Put("/ota/pilot-outlet", h.SetOtaPilotOutlet)
		call := func(method, path string, body any) (int, []byte) {
			t.Helper()
			raw, err := json.Marshal(body)
			if err != nil {
				t.Fatal(err)
			}
			c := context.WithValue(ctx, auth.CtxUserID, admin)
			rec := httptest.NewRecorder()
			router.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(string(raw))).WithContext(c))
			return rec.Code, rec.Body.Bytes()
		}
		refused := func(label string, status int, message string, code int, body []byte) {
			t.Helper()
			var out struct{ Error string }
			if err := json.Unmarshal(body, &out); err != nil || code != status || out.Error != message {
				t.Errorf("%s: %d %s, want %d %q", label, code, body, status, message)
			}
		}
		list := func(code int, body []byte) api.OtaReleaseList {
			t.Helper()
			var out api.OtaReleaseListResponse
			if err := json.Unmarshal(body, &out); err != nil || code != http.StatusOK {
				t.Fatalf("list: %d %s", code, body)
			}
			return out.Data
		}
		in := func(version string) ota.Release {
			r := release(version, 14)
			r.URL = "https://storage.googleapis.com/test-ota-bucket/pos/android/14/" + version + ".zip"
			return r
		}
		publishHTTP := func(version string) string {
			t.Helper()
			code, body := call(http.MethodPost, "/ota/publish", in(version))
			var out struct{ ID string }
			if err := json.Unmarshal(body, &out); err != nil || code != http.StatusOK || out.ID == "" {
				t.Fatalf("publish %s: %d %s", version, code, body)
			}
			return out.ID
		}

		older := publishHTTP("2.30.0")
		newer := publishHTTP("2.31.0")
		code, body := call(http.MethodPost, "/ota/publish", in("2.31.0"))
		refused("same version again", http.StatusConflict, ota.ErrVersionUsed.Error(), code, body)
		code, body = call(http.MethodPost, "/ota/publish", in("2.29.0"))
		refused("lower version", http.StatusConflict, ota.ErrVersionNotHigher.Error(), code, body)

		code, body = call(http.MethodPost, "/ota/releases/"+older+"/open", nil)
		refused("open the older pilot", http.StatusConflict, "Sudah ada rilis yang lebih baru untuk APK ini.", code, body)
		code, body = call(http.MethodPost, "/ota/releases/"+unknown+"/open", nil)
		refused("open an unknown release", http.StatusNotFound, "Rilis tidak ditemukan.", code, body)
		code, body = call(http.MethodPost, "/ota/releases/"+unknown+"/withdraw", nil)
		refused("withdraw an unknown release", http.StatusNotFound, "Rilis tidak ditemukan.", code, body)

		got := list(call(http.MethodPost, "/ota/releases/"+newer+"/open", nil))
		if len(got.Releases) != 2 || got.Releases[0].Status != "open" || got.Releases[0].Id.String() != newer ||
			got.Releases[1].Status != "replaced" {
			t.Errorf("after opening: %+v", got.Releases)
		}
		if next, err := got.Releases[0].NextPilotVersion.Get(); err != nil || next != "2.30.0" || !got.Releases[0].NextOpenVersion.IsNull() {
			t.Errorf("what comes back after withdrawing: %+v", got.Releases[0])
		}
		got = list(call(http.MethodPost, "/ota/releases/"+newer+"/withdraw", nil))
		if got.Releases[0].Status != "withdrawn" || got.Releases[1].Status != "pilot" {
			t.Errorf("after withdrawing: %+v", got.Releases)
		}
		code, body = call(http.MethodPost, "/ota/releases/"+newer+"/open", nil)
		refused("open a withdrawn release", http.StatusConflict, "Rilis ini sudah ditarik.", code, body)

		code, body = call(http.MethodPut, "/ota/pilot-outlet", map[string]string{"outletId": closed})
		refused("closed pilot outlet", http.StatusConflict, "Outlet ini tidak aktif.", code, body)
		code, body = call(http.MethodPut, "/ota/pilot-outlet", map[string]string{"outletId": unknown})
		refused("unknown pilot outlet", http.StatusNotFound, "Outlet tidak ditemukan.", code, body)
		got = list(call(http.MethodPut, "/ota/pilot-outlet", map[string]string{"outletId": other}))
		bucket, errB := got.Bucket.Get()
		pilotID, errP := got.PilotOutletId.Get()
		name, errN := got.PilotOutletName.Get()
		if errB != nil || errP != nil || errN != nil || bucket != "test-ota-bucket" || pilotID.String() != other || name != "Outlet Lain" {
			t.Errorf("list head: %q %v %q (%v %v %v)", bucket, pilotID, name, errB, errP, errN)
		}
		// Every field is present, and what is not known or did not happen is null.
		_, body = call(http.MethodGet, "/ota/releases", nil)
		var shape struct {
			Data struct {
				Releases []map[string]any `json:"releases"`
			} `json:"data"`
		}
		if err := json.Unmarshal(body, &shape); err != nil || len(shape.Data.Releases) != 2 {
			t.Fatalf("list shape: %s", body)
		}
		row := shape.Data.Releases[1] // published, never opened or withdrawn
		for _, key := range []string{"openedAt", "openedByName", "withdrawnAt", "withdrawnByName"} {
			if v, present := row[key]; !present || v != nil {
				t.Errorf("%s = %v (present %v), want null", key, v, present)
			}
		}
		if row["nativeVersionCode"] != float64(14) || row["createdByName"] != "Admin Rilis" || row["size"] != float64(10) {
			t.Errorf("row %v", row)
		}

		// A newer file outside the bucket reaches no tablet: the list says so, it cannot be opened, and
		// it does not keep the release before it from being opened. Another platform is not listed.
		outside := publish("2.32.0", 14)
		exec(`INSERT INTO ota_releases(platform,version,url,checksum,native_version_code) VALUES('ios','9.0.0','https://storage.googleapis.com/test-ota-bucket/a.zip','x',14)`)
		shown := func(l api.OtaReleaseList) (out []string) {
			for _, r := range l.Releases {
				out = append(out, r.Version+":"+string(r.Status))
			}
			return out
		}
		if got := shown(list(call(http.MethodGet, "/ota/releases", nil))); !slices.Equal(got, []string{"2.32.0:unavailable", "2.31.0:withdrawn", "2.30.0:pilot"}) {
			t.Errorf("a newer file outside the bucket: %v", got)
		}
		code, body = call(http.MethodPost, "/ota/releases/"+outside+"/open", nil)
		refused("open a file outside the bucket", http.StatusConflict, "Berkas rilis ini berada di luar penyimpanan server, jadi tidak bisa dibuka.", code, body)
		if got := shown(list(call(http.MethodPost, "/ota/releases/"+older+"/open", nil))); !slices.Equal(got, []string{"2.32.0:unavailable", "2.31.0:withdrawn", "2.30.0:open"}) {
			t.Errorf("after opening the release before it: %v", got)
		}
	})
}
