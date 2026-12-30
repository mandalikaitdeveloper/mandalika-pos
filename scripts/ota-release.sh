#!/usr/bin/env bash
# Build the POS web bundle, Capgo-zip it, upload to GCS, register via /ota/publish.
# The release reaches the pilot outlet only; an admin opens it for every tablet in the Backoffice
# (Pengaturan > Tablet POS). The server is asked first: it must know pilot releases, publish from
# the same bucket and accept the version. An uploaded file is never overwritten.
#
# Usage: make ota-release VERSION=1.0.1
#        (or: VERSION=1.0.1 bash scripts/ota-release.sh)
#
# Secrets are injected from GCP Secret Manager and are NEVER echoed: the admin
# password is passed to curl via stdin (never argv), and the bearer token only
# ever lives in a shell variable / request header. Nothing sensitive is printed.
#
# Each bundle targets exactly ONE APK build (native versionCode): /ota/check only
# offers it to devices on that build (min-version guard, backend mig 0049).
#
# Gate: refuses unless HEAD is a clean, pushed commit whose required CI gates passed; the
# release is bound to that commit (commitSha). OTA_RELEASE_TYPE=test (default) |
# production (production also runs scripts/ci/release_debug_gate_cli.mjs).
#
# Journal guard (A35): refuses journal-file changes since the APK's build commit unless
# OTA_JOURNAL_CHANGE_ACK=1, and requires the commit to descend from it (APK_BUILD_SHA).
#
# Target: TARGET=production (default) | staging (make ota-release VERSION=x.y.z TARGET=staging).
# staging uses the staging server, bucket, app id and admin secret, builds with the staging
# web variables, and needs a commit on origin/staging; production needs a commit on origin/main.
#
# Optional overrides: OTA_API_URL, OTA_BACKOFFICE_URL (staging), OTA_ADMIN_EMAIL, NATIVE_VERSION_CODE, OTA_RELEASE_TYPE,
# APK_BUILD_SHA, OTA_JOURNAL_CHANGE_ACK.
set -euo pipefail

# --- Inputs & validation -------------------------------------------------
VERSION="${VERSION:?set VERSION=x.y.z}"
# The same rule as the server: no "v", no suffix, no leading zeros.
[[ "$VERSION" =~ ^(0|[1-9][0-9]{0,4})(\.(0|[1-9][0-9]{0,4})){2}$ ]] || {
  echo "VERSION must be x.y.z, digits only, no leading zeros (got '$VERSION')" >&2
  exit 1
}
OTA_RELEASE_TYPE="${OTA_RELEASE_TYPE:-test}"
case "$OTA_RELEASE_TYPE" in
  test | production) ;;
  *) echo "OTA_RELEASE_TYPE must be test or production (got '$OTA_RELEASE_TYPE')" >&2; exit 1 ;;
esac

PROD_BASE="https://mandalika-pos-538849926142.asia-southeast2.run.app"
TARGET="${TARGET:-production}"
case "$TARGET" in
  production)
    BASE="${OTA_API_URL:-$PROD_BASE}"
    BUCKET_NAME="mandalika-pos-ota"
    APP_ID="com.mandalika.pos"                    # matches apps/pos/capacitor.config.ts
    ADMIN_SECRET="SEED_ADMIN_PASSWORD"
    # Explicit, so stray VITE_* variables left in the shell never reach a production build.
    BUILD_ENV=(VITE_APP_ENV=production VITE_BACKOFFICE_URL=https://mandalika-pos.pages.dev)
    case "$BASE" in
      *staging*) echo "production OTA refused: the server address looks like staging ('$BASE')" >&2; exit 1 ;;
    esac
    ;;
  staging)
    BASE="${OTA_API_URL:-https://mandalika-pos-staging-538849926142.asia-southeast2.run.app}"
    case "$BASE" in
      https://mandalika-pos-staging-*|https://stg---mandalika-pos-staging-*) ;;
      *) echo "staging OTA refused: the server address must be the mandalika-pos-staging service (got '$BASE')" >&2; exit 1 ;;
    esac
    BUCKET_NAME="mandalika-pos-ota-staging"
    APP_ID="com.mandalika.pos.staging"
    ADMIN_SECRET="SEED_ADMIN_PASSWORD_STAGING"
    BUILD_ENV=(VITE_APP_ENV=staging "VITE_BACKOFFICE_URL=${OTA_BACKOFFICE_URL:-https://staging.mandalika-pos.pages.dev}")
    ;;
  *) echo "TARGET must be production or staging (got '$TARGET')" >&2; exit 1 ;;
esac
BUCKET="gs://$BUCKET_NAME"
ADMIN_EMAIL="${OTA_ADMIN_EMAIL:-admin@mandalika.test}"
REPO_ROOT="$(git rev-parse --show-toplevel)"
ROOT="$REPO_ROOT"
cd "$ROOT"

# --- Release gate (A34): clean, pushed commit with all required CI gates green ---
# shellcheck source=lib/require-green-ci.sh
source "$REPO_ROOT/scripts/lib/require-green-ci.sh"
require_green_ci || exit 1
# The released commit must be on the target's branch (staging commits are CI-green too).
require_sha_on_target "$RELEASE_SHA" "$TARGET" || exit 1
echo "OTA target: $TARGET ($BASE, $BUCKET, $APP_ID)"

# --- Journal rollback-compatibility guard (A35, RUNBOOK): before anything is built ---
# Env: APK_BUILD_SHA (required with NATIVE_VERSION_CODE), OTA_JOURNAL_CHANGE_ACK=1.
# shellcheck source=lib/ota-journal-guard.sh
source "$REPO_ROOT/scripts/lib/ota-journal-guard.sh"
ota_journal_guard "$RELEASE_SHA" || exit 1
# shellcheck source=lib/ota-publish.sh
source "$REPO_ROOT/scripts/lib/ota-publish.sh"

# Build from a clean checkout of exactly the tested commit, never the working tree.
WT="$(mktemp -d)"
cleanup() { cd "$REPO_ROOT" && { git worktree remove --force "$WT" >/dev/null 2>&1 || rm -rf "$WT"; git worktree prune; }; }
trap cleanup EXIT
git worktree add --detach "$WT" "$RELEASE_SHA" 2>/dev/null || { echo "could not create worktree for ${RELEASE_SHA:0:7}" >&2; exit 1; }
ROOT="$WT"
cd "$ROOT"
echo "building from a clean checkout of ${RELEASE_SHA:0:7}"

case "$OTA_RELEASE_TYPE" in
  test) echo "OTA release type: test (debug settings allowed)" ;;
  production)
    # The web bundle carries SyncProvider's debug flag; refuse a production bundle that enables it.
    node "$ROOT/scripts/ci/release_debug_gate_cli.mjs" || {
      echo "production OTA refused: debug gate failed" >&2
      exit 1
    }
    echo "OTA release type: production (debug gate passed)"
    ;;
esac

# When overriding NATIVE_VERSION_CODE, build from the commit that matches the target APK.
NATIVE_CODE="${NATIVE_VERSION_CODE:-$(sed -n 's/^[[:space:]]*versionCode[[:space:]]\+\([0-9]\+\).*/\1/p' apps/pos/android/app/build.gradle | head -1)}"
[[ "$NATIVE_CODE" =~ ^[1-9][0-9]*$ ]] || {
  echo "could not determine the APK versionCode (got '$NATIVE_CODE'); set NATIVE_VERSION_CODE=<n>" >&2
  exit 1
}
echo "targets APK versionCode $NATIVE_CODE (apps/pos/android/app/build.gradle; override with NATIVE_VERSION_CODE)"

# --- 1. Ask the server before anything is built --------------------------
ota_login || exit 1
ota_preflight "$VERSION" "$NATIVE_CODE" "$BUCKET_NAME" || exit 1

# --- 2. Build the POS web bundle against the target API --------------------
corepack pnpm install --frozen-lockfile
env VITE_API_URL="$BASE" ${BUILD_ENV[@]+"${BUILD_ENV[@]}"} corepack pnpm --filter @mandalika/pos build

# --- 3. Capgo-format zip (checksum + zip file) ---------------------------
# `bundle zip --json` prints progress lines then a JSON object with keys
# {bundle, filename, checksum} (NO size, NO path). The zip is written into the
# current directory (== apps/pos here) as <filename>; size is derived from it.
# Run from apps/pos: the CLI reads capacitor.config.ts and resolves @capgo/capacitor-updater
# from the cwd, and needs --package-json to find the plugin in a pnpm workspace. The CLI
# version is pinned so a new release cannot change the zip format under a release.
CAPGO_CLI_VERSION="${CAPGO_CLI_VERSION:-8.83.0}"
ZIP_NAME="pos-$VERSION.zip"
ZIPJSON=$(cd "$ROOT/apps/pos" && npx "@capgo/cli@$CAPGO_CLI_VERSION" bundle zip "$APP_ID" \
  --path dist --bundle "$VERSION" --name "$ZIP_NAME" --package-json package.json --json)
CHECKSUM=$(printf '%s' "$ZIPJSON" | json_get checksum)
ZIP="$ROOT/apps/pos/$(printf '%s' "$ZIPJSON" | json_get filename)"
[ -n "$CHECKSUM" ] || { echo "capgo zip: no checksum in --json output" >&2; exit 1; }
[ -f "$ZIP" ] || { echo "capgo zip not found at '$ZIP' — check the CLI --json output keys" >&2; exit 1; }
SIZE=$(wc -c < "$ZIP" | tr -d '[:space:]')
ota_check_zip "$ZIP" "$CHECKSUM" || exit 1

# --- 4. Upload to the public bucket --------------------------------------
OBJECT="$(ota_object_path "$NATIVE_CODE" "$VERSION")"
URL="https://storage.googleapis.com/$BUCKET_NAME/$OBJECT"
ota_upload "$ZIP" "$BUCKET/$OBJECT" || exit 1

# --- 5. Check the public file, then register the release (admin) ----------
unpublished() {
  echo "the file is uploaded but not published; run again with the next version number" >&2
  exit 1
}
ota_verify_upload "$URL" "$CHECKSUM" || unpublished
# Signed in again: the build can outlast the access token.
ota_login || unpublished
rc=0
ota_publish "{\"platform\":\"android\",\"version\":\"$VERSION\",\"url\":\"$URL\",\"checksum\":\"$CHECKSUM\",\"size\":$SIZE,\"nativeVersionCode\":$NATIVE_CODE,\"commitSha\":\"$RELEASE_SHA\",\"releaseType\":\"$OTA_RELEASE_TYPE\"}" "$VERSION" "$NATIVE_CODE" "$CHECKSUM" || rc=$?
case "$rc" in
  0) ;;
  2)
    echo "the file is uploaded, but the result of publishing is unknown: check the release list before running again" >&2
    exit 1
    ;;
  *) unpublished ;;
esac

echo "OTA $VERSION published for the pilot outlet (id=$ID, size=${SIZE}B) -> $URL"
echo "Open it for every tablet in Backoffice > Pengaturan > Tablet POS."
echo "Row for the release list:"
ota_ledger_row "$TARGET" "$VERSION" "$NATIVE_CODE" "$RELEASE_SHA" "$CHECKSUM" "$OTA_RELEASE_TYPE" "$ID"
