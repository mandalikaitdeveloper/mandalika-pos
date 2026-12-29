#!/usr/bin/env bash
# Tests for ota-publish.sh and ota-release.sh. gcloud, curl, corepack and npx are stand-ins:
# nothing is built, uploaded or sent. The server address is a name that can never resolve.
# Run: bash scripts/lib/ota-publish.test.sh
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WORK="$(mktemp -d)" || exit 1
trap 'rm -rf "${WORK:?}"' EXIT
FAILS=0
pass() { echo "PASS: $1"; }
fail() { echo "FAIL: $1"; [ -z "${2:-}" ] || printf '%s\n' "$2" | sed 's/^/    /'; FAILS=$((FAILS + 1)); }

# --- Stand-ins ---------------------------------------------------------------
mkdir -p "$WORK/bin" "$WORK/state"
export STUB="$WORK/state"
cat >"$WORK/bin/gcloud" <<'STUB_EOF'
#!/usr/bin/env bash
echo "gcloud $*" >>"$STUB/calls"
case "$1 $2" in
  "secrets versions") echo "stand-in-password" ;;
  "storage cp")
    [ ! -f "$STUB/upload_fails" ] || { echo "HTTPError 412: conditionNotMet" >&2; exit 1; }
    cp "${@: -2:1}" "$STUB/object" ;;
  *) echo "unexpected gcloud call: $*" >&2; exit 9 ;;
esac
STUB_EOF
cat >"$WORK/bin/curl" <<'STUB_EOF'
#!/usr/bin/env bash
out=""; url=""; status=""; auth=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift ;;
    -w) status=1; shift ;;
    -X) shift ;;
    -H) [ "$2" != "Authorization: Bearer stand-in-token" ] || auth=1; shift ;;
    --data | -d) if [ "$2" = "@-" ]; then cat >/dev/null; else printf '%s' "$2" >"$STUB/sent"; fi; shift ;;
    http*) url="$1" ;;
  esac
  shift
done
echo "curl $url" >>"$STUB/calls"
case "$url" in
  */api/v1/auth/login) echo '{"data":{"access":"stand-in-token"}}' ;;
  */api/v1/ota/releases)
    cat "$STUB/list"
    code="$(cat "$STUB/list_status")"
    [ -n "$auth" ] || code=401
    [ -z "$status" ] || printf '\n%s' "$code" ;;
  */api/v1/ota/publish)
    [ -n "$auth" ] || { echo '{"error":"unauthorized"}'; exit 0; }
    # stored: the list the server has once the request is in. The answer is then lost.
    if [ -f "$STUB/stored" ]; then
      cp "$STUB/stored" "$STUB/list"
      [ ! -f "$STUB/list_dies" ] || echo 503 >"$STUB/list_status"
      echo "curl: (52) Empty reply from server" >&2
      exit 52
    fi
    cat "$STUB/publish" ;;
  https://storage.googleapis.com/*)
    [ ! -f "$STUB/download_fails" ] || exit 22
    cp "$STUB/object" "$out"
    [ ! -f "$STUB/download_changed" ] || echo changed >>"$out" ;;
  *) echo "unexpected curl call: $url" >&2; exit 9 ;;
esac
STUB_EOF
cat >"$WORK/bin/corepack" <<'STUB_EOF'
#!/usr/bin/env bash
echo "corepack $*" >>"$STUB/calls"
STUB_EOF
cat >"$WORK/bin/npx" <<'STUB_EOF'
#!/usr/bin/env bash
echo "npx $*" >>"$STUB/calls"
while [ $# -gt 0 ]; do [ "$1" = "--name" ] && name="$2"; shift; done
echo "stand-in zip" >"$name"
sum="$(sha256sum <"$name" | cut -d' ' -f1)"
[ ! -f "$STUB/cli_checksum_wrong" ] || sum="$(printf '0%.0s' {1..64})"
printf 'Zipping\n{"bundle":"x","filename":"%s","checksum":"%s"}\n' "$name" "$sum"
STUB_EOF
chmod +x "$WORK/bin/"*
export PATH="$WORK/bin:$PATH"
for tool in gcloud curl corepack npx; do
  [ "$(command -v "$tool")" = "$WORK/bin/$tool" ] || { echo "FAIL: the $tool stand-in is not first on PATH"; exit 1; }
done

BUCKET_NAME=mandalika-pos-ota-staging
export BASE=https://mandalika-pos-staging-test.invalid

# rel <version> <build> <withdrawnAt json>
rel() { printf '{"version":"%s","nativeVersionCode":%s,"withdrawnAt":%s}' "$1" "$2" "${3:-null}"; }
# server <releases json> [bucket json] [pilot outlet json] [status]
server() {
  printf '{"data":{"bucket":%s,"pilotOutletId":%s,"releases":[%s]}}' \
    "${2:-\"$BUCKET_NAME\"}" "${3:-\"00000000-0000-4000-8000-000000000b01\"}" "$1" >"$STUB/list"
  echo "${4:-200}" >"$STUB/list_status"
}
reset() {
  local f
  for f in calls sent object list list_status publish upload_fails download_fails download_changed cli_checksum_wrong stored list_dies; do
    rm -f "${STUB:?}/$f"
  done
  echo '{"id":"11111111-1111-4111-8111-111111111111"}' >"$STUB/publish"
  server ""
}

# --- The helpers -------------------------------------------------------------
# shellcheck source=ota-publish.sh
source "$HERE/ota-publish.sh"
TOK=stand-in-token

# expect <name> <0|1> <text the output must have> <command...>
expect() {
  local name="$1" want="$2" text="$3" out rc
  shift 3
  out=$("$@" 2>&1); rc=$?
  if { [ "$want" = 0 ] && [ $rc -ne 0 ]; } || { [ "$want" = 1 ] && [ $rc -eq 0 ]; }; then
    fail "$name (rc=$rc)" "$out"
  elif [[ "$out" != *"$text"* ]]; then
    fail "$name (no '$text')" "$out"
  else
    pass "$name"
  fi
}
preflight() { ota_preflight "$1" 14 "$BUCKET_NAME"; }

[ "$(ota_object_path 14 2.33.0)" = "pos/android/14/2.33.0.zip" ] && pass "the build is in the file path" || fail "the build is in the file path"

reset; server "" '""' null 404
expect "a server without the release list stops the release" 1 "deploy the server first" preflight 2.33.0
reset; server "" '""' null 405
expect "a server that refuses the method is as old" 1 "deploy the server first" preflight 2.33.0
for status in 429 500 503; do
  reset; server "" '""' null "$status"
  expect "HTTP $status is a reason to try again" 1 "the server answered HTTP $status, try again" preflight 2.33.0
  out=$(preflight 2.33.0 2>&1)
  [[ "$out" != *"deploy"* ]] && pass "HTTP $status does not ask for a deploy" || fail "HTTP $status does not ask for a deploy" "$out"
done
reset; server "" null null 403
expect "an account that may not list releases is told so" 1 "admin account" preflight 2.33.0
reset; echo 'not json' >"$STUB/list"
expect "an unreadable list stops the release" 1 "could not read the release list" preflight 2.33.0
reset; server "" '"mandalika-pos-ota"'
expect "a server on another bucket stops the release" 1 "set OTA_BUCKET on the server" preflight 2.33.0
reset; server "" null
expect "a server without a bucket stops the release" 1 "set OTA_BUCKET on the server" preflight 2.33.0
reset; server "$(rel 2.33.0 14)"
expect "a version already released is refused" 1 "already released" preflight 2.33.0
reset; server "$(rel 2.10.0 14)"
expect "a lower version is refused" 1 "higher than 2.10.0" preflight 2.9.0
reset; server "$(rel 99.0.0 14 '"2026-12-30T00:00:00Z"'),$(rel 2.30.0 14)"
expect "a withdrawn version number stays used" 1 "already released" preflight 99.0.0
expect "a withdrawn release does not block a lower number" 0 "" preflight 2.33.0
reset; server "$(rel 2.9.0 14)"
expect "a higher version is accepted, compared as numbers" 0 "" preflight 2.10.0
reset; server "$(rel 3.0.0 15),$(rel 2.30.0 14)"
expect "releases for another APK build do not count" 0 "" preflight 2.31.0
reset; server "" "\"$BUCKET_NAME\"" null
expect "no pilot outlet is only a notice" 0 "no pilot outlet is chosen" preflight 2.33.0

reset; echo zip >"$WORK/a.zip"
expect "upload" 0 "" ota_upload "$WORK/a.zip" "gs://$BUCKET_NAME/x.zip"
grep -q -- '^gcloud storage cp --if-generation-match=0 ' "$STUB/calls" &&
  pass "the upload refuses to overwrite" || fail "the upload refuses to overwrite" "$(cat "$STUB/calls")"
touch "$STUB/upload_fails"
expect "a refused upload stops" 1 "Nothing was published; use the next version number" ota_upload "$WORK/a.zip" "gs://$BUCKET_NAME/x.zip"

reset; cp "$WORK/a.zip" "$STUB/object"; sum="$(sha256sum <"$WORK/a.zip" | cut -d' ' -f1)"
expect "the public file is the built one" 0 "" ota_verify_upload "https://storage.googleapis.com/$BUCKET_NAME/x.zip" "$sum"
touch "$STUB/download_changed"
expect "a changed download stops" 1 "not the file that was built" ota_verify_upload "https://storage.googleapis.com/$BUCKET_NAME/x.zip" "$sum"
rm -f "${STUB:?}/download_changed"; touch "$STUB/download_fails"
expect "a failed download stops" 1 "could not download" ota_verify_upload "https://storage.googleapis.com/$BUCKET_NAME/x.zip" "$sum"

row="$(ota_ledger_row staging 2.33.0 14 abc123 def456 test id-1)"
[[ "$row" =~ ^\|\ [0-9]{4}-[0-9]{2}-[0-9]{2}\ \|\ OTA\ \|\ staging\ \|\ 2\.33\.0\ \|\ 14\ \|\ \`abc123\`\ \|\ \`def456\`\ \|\ test\ \|\ id-1\ \|$ ]] &&
  pass "release list row" || fail "release list row" "$row"

# --- The whole release script, in a scratch repository -----------------------
R="$WORK/repo"
mkdir -p "$R/scripts/lib" "$R/scripts/ci" "$R/apps/pos/android/app"
cp "$HERE/../ota-release.sh" "$R/scripts/"
cp "$HERE/ota-publish.sh" "$R/scripts/lib/"
# The CI and journal gates have their own tests; here they always pass.
cat >"$R/scripts/lib/require-green-ci.sh" <<'STUB_EOF'
require_green_ci() { RELEASE_SHA="$(git rev-parse HEAD)"; }
require_sha_on_target() { :; }
STUB_EOF
echo 'ota_journal_guard() { :; }' >"$R/scripts/lib/ota-journal-guard.sh"
echo '        versionCode 14' >"$R/apps/pos/android/app/build.gradle"
echo '{}' >"$R/apps/pos/package.json"
git -C "$R" init -q
git -C "$R" -c core.autocrlf=false add -A
git -C "$R" -c user.name=t -c user.email=t@example.invalid -c commit.gpgsign=false commit -qm scratch

release() { (cd "$R" && VERSION="${1:-2.33.0}" TARGET="${TARGET:-staging}" OTA_API_URL="$BASE" bash scripts/ota-release.sh); }
called() { grep -q -- "$1" "$STUB/calls" 2>/dev/null; }
line_of() { grep -n -m1 -- "$1" "$STUB/calls" | cut -d: -f1; }

reset
out=$(release 2>&1); rc=$?
[ $rc -eq 0 ] && [[ "$out" == *"published for the pilot outlet"* ]] && [[ "$out" == *"| OTA | staging | 2.33.0 | 14 |"* ]] &&
  pass "a release runs to the end" || fail "a release runs to the end (rc=$rc)" "$out"
a=$(line_of /api/v1/ota/releases); b=$(line_of 'corepack pnpm install'); c=$(line_of 'storage cp'); d=$(line_of "curl https://storage.googleapis.com/"); e=$(line_of /api/v1/ota/publish)
[ -n "$a" ] && [ -n "$e" ] && [ "$a" -lt "$b" ] && [ "$b" -lt "$c" ] && [ "$c" -lt "$d" ] && [ "$d" -lt "$e" ] &&
  pass "server first, then build, upload, download and register" || fail "order of the steps" "$(cat "$STUB/calls")"
[ "$(grep -c /api/v1/auth/login "$STUB/calls")" = 2 ] && pass "signs in again before registering" || fail "signs in again before registering"
called "gs://$BUCKET_NAME/pos/android/14/2.33.0.zip" && pass "uploads under the build number" || fail "uploads under the build number" "$(cat "$STUB/calls")"
sent="$(cat "$STUB/sent")"
[[ "$sent" == *"\"url\":\"https://storage.googleapis.com/$BUCKET_NAME/pos/android/14/2.33.0.zip\""* ]] && [[ "$sent" == *'"releaseType":"test"'* ]] &&
  pass "registers the same address and the release type" || fail "publish request" "$sent"
[[ "$sent" == *"\"commitSha\":\"$(git -C "$R" rev-parse HEAD)\""* ]] &&
  pass "registers the released commit" || fail "registers the released commit" "$sent"
called 'secret=SEED_ADMIN_PASSWORD_STAGING' && called 'bundle zip com.mandalika.pos.staging ' &&
  pass "staging signs in and zips as staging" || fail "staging signs in and zips as staging" "$(cat "$STUB/calls")"

reset; server "" '"mandalika-pos-ota"'
out=$(TARGET=production BASE=https://mandalika-pos-test.invalid release 2>&1); rc=$?
sent="$(cat "$STUB/sent" 2>/dev/null)"
[ $rc -eq 0 ] && called "gs://mandalika-pos-ota/pos/android/14/2.33.0.zip" &&
  [[ "$sent" == *'"url":"https://storage.googleapis.com/mandalika-pos-ota/pos/android/14/2.33.0.zip"'* ]] &&
  called 'secret=SEED_ADMIN_PASSWORD$' && called 'bundle zip com.mandalika.pos ' &&
  pass "production uses the production bucket, secret and app id" || fail "production target (rc=$rc)" "$out"

# stops <name> <text> <call that must not have happened> [version]
stops() {
  local out rc
  out=$(release "${4:-2.33.0}" 2>&1); rc=$?
  if [ $rc -ne 0 ] && [[ "$out" == *"$2"* ]] && ! called "$3"; then pass "$1"; else fail "$1 (rc=$rc)" "$out"; fi
}
reset; server "" "\"$BUCKET_NAME\"" null 404; stops "an old server stops the script before the build" "deploy the server first" corepack
reset; server "$(rel 2.33.0 14)"; stops "a used version stops the script before the build" "already released" corepack
reset; stops "a version the server cannot read stops the script" "VERSION must be" curl 02.1.0
for call in curl corepack; do
  reset; OTA_RELEASE_TYPE=prod stops "an unknown release type stops the script before any $call call" "OTA_RELEASE_TYPE must be" "$call"
done
reset; touch "$STUB/cli_checksum_wrong"; stops "a wrong checksum stops before the upload" "checksum" "storage cp"
reset; touch "$STUB/upload_fails"; stops "a refused upload is not registered" "Nothing was published" /api/v1/ota/publish
reset; touch "$STUB/download_changed"; stops "a changed download is not registered" "uploaded but not published" /api/v1/ota/publish
reset; echo '{"error":"nope"}' >"$STUB/publish"
out=$(release 2>&1); rc=$?
[ $rc -ne 0 ] && [[ "$out" == *"uploaded but not published; run again with the next version number"* ]] &&
  pass "a refused registration says what to do" || fail "a refused registration (rc=$rc)" "$out"

# The answer to the registration can be lost after the server stored the release.
# stored <version> <build> <checksum>: the list the server has afterwards.
ZIP_SUM="$(echo "stand-in zip" | sha256sum | cut -d' ' -f1)"
stored() {
  printf '{"data":{"bucket":"%s","pilotOutletId":null,"releases":[{"id":"22222222-2222-4222-8222-222222222222","version":"%s","nativeVersionCode":%s,"checksum":"%s","withdrawnAt":null}]}}' \
    "$BUCKET_NAME" "$1" "$2" "$3" >"$STUB/stored"
}
reset; stored 2.33.0 14 "$ZIP_SUM"
out=$(release 2>&1); rc=$?
[ $rc -eq 0 ] && [[ "$out" == *"published for the pilot outlet (id=22222222-2222-4222-8222-222222222222"* ]] &&
  [[ "$out" == *"| 22222222-2222-4222-8222-222222222222 |"* ]] && [[ "$out" != *"not published"* ]] &&
  pass "a lost answer is looked up in the release list" || fail "a lost answer, release stored (rc=$rc)" "$out"
# not_it <name> <version> <build> <checksum>: a row that is not this release.
not_it() {
  local out rc
  reset; stored "$2" "$3" "$4"
  out=$(release 2>&1); rc=$?
  if [ $rc -ne 0 ] && [[ "$out" == *"uploaded but not published"* ]] && [[ "$out" != *"| OTA |"* ]]; then pass "$1"; else fail "$1 (rc=$rc)" "$out"; fi
}
not_it "another version in the list is not this release" 2.32.0 14 "$ZIP_SUM"
not_it "another APK build in the list is not this release" 2.33.0 15 "$ZIP_SUM"
not_it "another file in the list is not this release" 2.33.0 14 "$(printf '0%.0s' {1..64})"
reset; stored 2.33.0 14 "$ZIP_SUM"; touch "$STUB/list_dies"
out=$(release 2>&1); rc=$?
[ $rc -ne 0 ] && [[ "$out" == *"result of publishing is unknown: check the release list"* ]] &&
  [[ "$out" != *"not published"* ]] && [[ "$out" != *"next version number"* ]] &&
  pass "without the list the result is unknown" || fail "a lost answer, list gone (rc=$rc)" "$out"

[ $FAILS -eq 0 ] || { echo "$FAILS test(s) failed"; exit 1; }
echo "all tests passed"
