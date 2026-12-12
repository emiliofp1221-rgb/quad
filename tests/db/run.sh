#!/usr/bin/env bash
# Usage: tests/db/run.sh <check.sql> [stop-before-migration.sql]
# Starts a throwaway Postgres in $TMPDIR, loads supabase-stub.sql, applies every
# migration in supabase/migrations in order (stopping BEFORE the named one when
# a second argument is given, to show a check failing without it), then runs
# the check file. Exits non-zero if any migration errors or any check FAILs.
# The check file gets psql variables :ROOT (repo root) and :SKIP_FIX (env
# SKIP_FIX, default 0) so a check that applies its own migration mid-file can
# be run without it to prove it fails.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
CHECK="$1"; STOP="${2:-}"
PGBIN="${PGBIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/quad-db.XXXXXX")"
PORT="${PGPORT_TEST:-$((20000 + RANDOM % 20000))}"
# PGLOG=1 prints the server log on exit (useful when start-up fails).
cleanup() {
  [ -n "${PGLOG:-}" ] && cat "$WORK/log" || true
  "$PGBIN/pg_ctl" -D "$WORK/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT
"$PGBIN/initdb" -D "$WORK/data" -U postgres -A trust >/dev/null
# Loopback TCP only: some sandboxes forbid creating Unix sockets.
"$PGBIN/pg_ctl" -D "$WORK/data" -o "-p $PORT -c listen_addresses=127.0.0.1 -c unix_socket_directories='' -c wal_level=logical" -l "$WORK/log" -w start >/dev/null
PSQL=("$PGBIN/psql" -h 127.0.0.1 -p "$PORT" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -X)
"${PSQL[@]}" -f "$ROOT/tests/db/supabase-stub.sql" >/dev/null
for f in "$ROOT"/supabase/migrations/*.sql; do
  [ -n "$STOP" ] && [ "$(basename "$f")" = "$(basename "$STOP")" ] && { echo "-- stopped before $(basename "$f")"; break; }
  "${PSQL[@]}" -f "$f" >/dev/null 2>"$WORK/err" || { echo "MIGRATION FAILED: $(basename "$f")"; cat "$WORK/err"; exit 2; }
done
OUT="$("${PSQL[@]}" -t -A -v ROOT="$ROOT" -v SKIP_FIX="${SKIP_FIX:-0}" -f "$CHECK" 2>&1)" || { echo "$OUT"; exit 3; }
echo "$OUT" | grep -E "^(PASS|FAIL)" || true
echo "$OUT" | grep -q "^FAIL" && exit 1
exit 0
