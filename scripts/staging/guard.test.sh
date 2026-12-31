#!/usr/bin/env bash
# Tests for guard.sh, and for the order of the steps of `copy-prod-to-staging.sh restore` (gcloud, psql and
# pg_restore stubbed), with FAKE connection strings only. Run: bash scripts/staging/guard.test.sh
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=guard.sh
source "$here/guard.sh"
FAILS=0
PROD="postgresql://postgres.prodref:p1@aws-0-ap.pooler.supabase.com:5432/postgres"
PROD_DIRECT="postgresql://postgres:p1@db.prodref.supabase.co:5432/postgres"
NEON="postgres://neon_owner:p2@ep-x.neon.tech/neondb?sslmode=require"
STG="postgresql://postgres.stgref:p3@aws-0-ap.pooler.supabase.com:5432/postgres"
t() { # name want(0|1) target prod...
  local name="$1" want="$2"; shift 2
  staging_assert_target "$@" >/dev/null 2>&1; local rc=$?
  { [ "$want" = 0 ] && [ $rc -eq 0 ]; } || { [ "$want" = 1 ] && [ $rc -ne 0 ]; } && echo "PASS: $name" || { echo "FAIL: $name (rc=$rc)"; FAILS=$((FAILS+1)); }
}
t "distinct staging project passes" 0 "$STG" "$PROD" "$NEON"
t "identical to production refused" 1 "$PROD" "$PROD" "$NEON"
t "identical to the Neon URL refused" 1 "$NEON" "$PROD" "$NEON"
t "same database, other password refused" 1 "postgresql://postgres.prodref:pp@aws-0-ap.pooler.supabase.com:5432/postgres?sslmode=require" "$PROD" "$NEON"
t "same project, transaction pooler port refused" 1 "postgresql://postgres.prodref:p1@aws-0-ap.pooler.supabase.com:6543/postgres" "$PROD" "$NEON"
t "same project, direct host refused" 1 "$PROD_DIRECT" "$PROD" "$NEON"
t "same project, host in upper case and no port refused" 1 "postgresql://postgres.prodref:p1@AWS-0-AP.pooler.supabase.com/postgres" "$PROD" "$NEON"
t "production given as direct host, target via pooler refused" 1 "postgresql://postgres.prodref:xx@aws-0-ap.pooler.supabase.com:6543/postgres" "$PROD_DIRECT" "$NEON"
t "target without a project ref refused" 1 "postgresql://someone:pq@other.example.com:5432/postgres" "$PROD" "$NEON"
t "keyword production URL refused (cannot compare)" 1 "$STG" "host=h dbname=d password=x" "$NEON"
t "empty target refused" 1 "" "$PROD" "$NEON"
t "unreadable production URL refused" 1 "$STG" "$PROD" ""
t "no production URL given refused" 1 "$STG"
t "keyword DSN target refused" 1 "host=h dbname=d password=x" "$PROD" "$NEON"
t "two @ target refused" 1 "postgres://u:p@w@h:5432/d" "$PROD" "$NEON"
out=$(staging_assert_target "$PROD" "$PROD" 2>&1); case "$out" in *p1*|*prodref*) echo "FAIL: message leaks the URL"; FAILS=$((FAILS+1));; *) echo "PASS: refusal message shows no URL";; esac

# restore: the rights of the app's tables are set before anything is loaded, and a failure there loads nothing.
STUBS="$(mktemp -d)" || exit 1
trap 'rm -rf "$STUBS"' EXIT
cat >"$STUBS/gcloud" <<EOF
#!/usr/bin/env bash
case "\$*" in *DATABASE_URL_STAGING) echo '$STG' ;; *DATABASE_URL_SUPABASE) echo '$PROD' ;; *) echo '$NEON' ;; esac
EOF
cat >"$STUBS/psql" <<'EOF'
#!/usr/bin/env bash
echo "psql $*" >>"$CALLS"
case "$*" in *_table_rights.sql*) exit "${RIGHTS_RC:-0}" ;; *"count(*) FROM pg_class"*) echo 0 ;; esac
EOF
cat >"$STUBS/pg_restore" <<'EOF'
#!/usr/bin/env bash
case "$1" in
  -l) echo "1; 0 0 TABLE public orders postgres" ;;
  --help) echo "  --restrict-key=RESTRICT_KEY" ;;
  --data-only) echo 0121_order_customer_warning.sql >"$5" ;;   # --data-only -t schema_migrations -f <file> <dump>
  *) echo "pg_restore $*" >>"$CALLS" ;;
esac
EOF
chmod +x "$STUBS/gcloud" "$STUBS/psql" "$STUBS/pg_restore"
: >"$STUBS/dump"
restore() { # exit code of the rights step
  : >"$STUBS/calls"
  echo stgref | (
    export PATH="$STUBS:$PATH" CALLS="$STUBS/calls" RIGHTS_RC="$1" TRGM_SCHEMA=public CRYPTO_SCHEMA=extensions
    for tool in gcloud psql pg_restore; do [ "$(command -v "$tool")" = "$STUBS/$tool" ] || exit 99; done   # never the real tools
    bash "$here/copy-prod-to-staging.sh" restore "$STUBS/dump"
  ) >/dev/null 2>&1
}
line() { grep -n -- "$1" "$STUBS/calls" | head -1 | cut -d: -f1; }
ok() { if "${@:2}"; then echo "PASS: $1"; else echo "FAIL: $1"; FAILS=$((FAILS+1)); fi; }
restore 0; rc=$?
ok "restore runs through with stubbed tools" [ "$rc" -eq 0 ]
extensions=$(line 'CREATE EXTENSION')
rights=$(line 'ON_ERROR_STOP=1 .*--single-transaction .*/0132_table_rights\.sql')
load=$(line 'mask\.sql')                    # the one transaction that loads the copy
ok "restore sets the rights after the extensions" [ "${extensions:-99}" -lt "${rights:-0}" ]
ok "restore sets the rights before the load" [ "${rights:-99}" -lt "${load:-0}" ]
restore 3; rc=$?
ok "restore stops when the rights cannot be set" [ "$rc" -eq 3 ]
ok "restore loads nothing then" [ -z "$(line 'mask\.sql')" ]

[ "$FAILS" -eq 0 ] || { echo "$FAILS failure(s)"; exit 1; }
echo "all passed"
