#!/usr/bin/env bash
# The server, upload and register steps of scripts/ota-release.sh. Sourced; nothing runs at
# source time. The caller sets BASE (the server), ADMIN_EMAIL and ADMIN_SECRET.
# Every step checks itself and returns 1: `set -e` does not reach into a function that is called
# with `|| exit 1`.

_ota_python() { command -v python >/dev/null 2>&1 && echo python || echo python3; }

# Parse a value out of a JSON blob on stdin, tolerating leading/trailing noise
# (the Capgo CLI prints progress lines before its JSON object). Prints an empty
# line on any parse error so callers can guard leniently.
json_get() {
  "$(_ota_python)" -c "
import sys, json
s = sys.stdin.read()
try:
    d = json.loads(s[s.index('{'):s.rindex('}') + 1])
    v = d
    for k in '$1'.split('.'):
        v = v[k] if isinstance(v, dict) else ''
    print(v if v is not None else '')
except Exception:
    print('')
" | tr -d '\r'
}

# ota_object_path <versionCode> <version>: the zip's path inside the bucket. The server accepts
# exactly this path.
ota_object_path() { printf 'pos/android/%s/%s.zip\n' "$1" "$2"; }

# ota_login: sets TOK. The password never touches argv: piped to curl via stdin, JSON-escaped by
# python (env-passed, not argv). Token stays in a variable; neither is printed.
ota_login() {
  local pw login
  TOK=""
  pw="$(gcloud secrets versions access latest --secret="$ADMIN_SECRET")" || { echo "could not read the secret $ADMIN_SECRET" >&2; return 1; }
  login=$(OTA_AE="$ADMIN_EMAIL" OTA_PW="$pw" "$(_ota_python)" -c \
    "import json,os;print(json.dumps({'email':os.environ['OTA_AE'],'password':os.environ['OTA_PW']}))" \
    | curl -sS -X POST "$BASE/api/v1/auth/login" -H 'Content-Type: application/json' --data @-) || true
  TOK=$(printf '%s' "$login" | json_get data.access)
  [ -n "$TOK" ] || { echo "login failed (no access token returned)" >&2; return 1; }
}

# ota_preflight <version> <versionCode> <bucket>: asks the server's release list before anything
# is built. It stops a server without that list (it would offer a release to every tablet at
# once), another bucket, and a version the server would refuse. The server checks again when the
# release is registered.
ota_preflight() {
  local resp status
  resp=$(curl -sS -w '\n%{http_code}' -H "Authorization: Bearer $TOK" "$BASE/api/v1/ota/releases") || {
    echo "could not reach $BASE" >&2
    return 1
  }
  status="${resp##*$'\n'}"
  case "$status" in
    200) ;;
    401 | 403) echo "the server refused the release list (HTTP $status): publishing needs an admin account" >&2; return 1 ;;
    404 | 405) echo "the server does not know pilot releases yet (HTTP $status): deploy the server first" >&2; return 1 ;;
    *) echo "the server answered HTTP $status, try again" >&2; return 1 ;;
  esac
  printf '%s' "${resp%$'\n'*}" | OTA_VERSION="$1" OTA_CODE="$2" OTA_BUCKET_NAME="$3" "$(_ota_python)" -c '
import json, os, re, sys

version, code, want = os.environ["OTA_VERSION"], int(os.environ["OTA_CODE"]), os.environ["OTA_BUCKET_NAME"]

def number(v):
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", v)
    return tuple(int(p) for p in m.groups()) if m else None

try:
    data = json.loads(sys.stdin.buffer.read().decode("utf-8"))["data"]
    bucket, pilot = data["bucket"], data["pilotOutletId"]
    same = [(r["version"], r["withdrawnAt"]) for r in data["releases"] if r["nativeVersionCode"] == code]
except (ValueError, KeyError, TypeError):
    sys.exit("could not read the release list from the server")
if bucket != want:
    sys.exit("the server publishes from %r, this script uploads to %r: set OTA_BUCKET on the server" % (bucket or "", want))
if any(v == version for v, _ in same):
    sys.exit("version %s was already released for APK versionCode %d; use a higher number" % (version, code))
offered = [(number(v), v) for v, withdrawn in same if not withdrawn and number(v)]
if offered and number(version) <= max(offered)[0]:
    sys.exit("version must be higher than %s, the newest release for APK versionCode %d" % (max(offered)[1], code))
if not pilot:
    print("notice: no pilot outlet is chosen; this release reaches no tablet until one is chosen or the release is opened", file=sys.stderr)
'
}

# ota_check_zip <zip> <checksum>: the checksum the Capgo CLI printed is the file's SHA-256.
ota_check_zip() {
  local got
  got=$(sha256sum <"$1" | cut -d' ' -f1)
  [ -n "$2" ] && [ "$got" = "$2" ] || { echo "the checksum from the zip step ('$2') is not the SHA-256 of $1 ($got)" >&2; return 1; }
}

# ota_upload <zip> <gs://destination>: never overwrites a file that is there (generation 0 means
# "only when the object does not exist").
ota_upload() {
  gcloud storage cp --if-generation-match=0 "$1" "$2" || {
    echo "upload refused: the file may already exist. Nothing was published; use the next version number." >&2
    return 1
  }
}

# ota_verify_upload <public url> <checksum>: what a tablet will download is what was built.
ota_verify_upload() {
  local file got
  file="$(mktemp)" || return 1
  if ! curl -fsS -o "$file" "$1"; then
    rm -f "$file"
    echo "could not download the uploaded file from $1" >&2
    return 1
  fi
  got=$(sha256sum <"$file" | cut -d' ' -f1)
  rm -f "$file"
  [ "$got" = "$2" ] || { echo "the file at $1 is not the file that was built (SHA-256 $got)" >&2; return 1; }
}

# ota_find_release <version> <versionCode> <checksum>: prints the id of that release in the
# server's list, "none" when the list does not have it, and nothing when the list cannot be read.
ota_find_release() {
  local resp
  resp=$(curl -sS -w '\n%{http_code}' -H "Authorization: Bearer $TOK" "$BASE/api/v1/ota/releases") || return 0
  [ "${resp##*$'\n'}" = 200 ] || return 0
  printf '%s' "${resp%$'\n'*}" | OTA_VERSION="$1" OTA_CODE="$2" OTA_SUM="$3" "$(_ota_python)" -c '
import json, os, sys

want = (os.environ["OTA_VERSION"], int(os.environ["OTA_CODE"]), os.environ["OTA_SUM"])
try:
    rows = json.loads(sys.stdin.buffer.read().decode("utf-8"))["data"]["releases"]
    ids = [r["id"] for r in rows if (r["version"], r["nativeVersionCode"], r["checksum"]) == want]
except (ValueError, KeyError, TypeError):
    sys.exit()
print(ids[0] if ids else "none")
' | tr -d '\r'
}

# ota_publish <json body> <version> <versionCode> <checksum>: registers the release and sets ID.
# An answer without an id is checked against the release list, because it can be lost after the
# server stored the release. Returns 1 when the release is not there, 2 when that is not known.
ota_publish() {
  local resp found
  resp=$(curl -sS -X POST "$BASE/api/v1/ota/publish" \
    -H "Authorization: Bearer $TOK" \
    -H 'Content-Type: application/json' \
    -d "$1") || true
  ID=$(printf '%s' "$resp" | json_get id)
  [ -z "$ID" ] || return 0
  echo "publish failed: ${resp:-no answer}" >&2
  found=$(ota_find_release "$2" "$3" "$4")
  case "$found" in
    "") return 2 ;;
    none) return 1 ;;
  esac
  ID="$found"
  echo "the release list has this release, so it is published" >&2
}

# ota_ledger_row <environment> <version> <versionCode> <commit> <checksum> <type> <id>: one row
# for the list of releases (date in UTC).
ota_ledger_row() {
  printf '| %s | OTA | %s | %s | %s | `%s` | `%s` | %s | %s |\n' "$(date -u +%Y-%m-%d)" "$1" "$2" "$3" "$4" "$5" "$6" "$7"
}
