#!/bin/bash
# Database checks without Supabase: applies the real migrations to a
# throwaway local Postgres (with a minimal Supabase stub) and runs one SQL test.
#
#   tests/db/run.sh tests/db/invite-forgery.sql            # all migrations
#   tests/db/run.sh tests/db/invite-forgery.sql <file.sql> # stop after <file.sql>
#
# Each check prints PASS or FAIL. Exit code is 1 if any check FAILs.
# Server and psql run inside this one command (sandbox-friendly).
set -u
here=$(cd "$(dirname "$0")" && pwd); repo=$(cd "$here/../.." && pwd)
B=${PG_BIN:-$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)}
W=$(mktemp -d "${TMPDIR:-/tmp}/quaddb.XXXXXX"); P=${PG_PORT:-55432}
trap '$B/pg_ctl -D $W/data -m fast stop >/dev/null 2>&1; rm -rf $W' EXIT
$B/initdb -D $W/data -U postgres -A trust >/dev/null || exit 2
$B/pg_ctl -D $W/data -o "-c listen_addresses=127.0.0.1 -c unix_socket_directories='' -p $P" -l $W/log -w start >/dev/null || { cat $W/log; exit 2; }
Q="psql -X -h 127.0.0.1 -p $P -U postgres -d postgres -q -v ON_ERROR_STOP=1"
$Q -f "$here/supabase-stub.sql" >/dev/null 2>&1 || { echo "stub failed"; exit 2; }
n=0
for f in "$repo"/supabase/migrations/*.sql; do
  if [ -n "${2:-}" ] && [[ "$(basename "$f")" > "$2" ]]; then break; fi
  $Q -f "$f" >/dev/null 2>$W/err || { echo "MIGRATION FAILED: $(basename "$f")"; cat $W/err; exit 2; }
  n=$((n+1))
done
echo "applied $n migrations"
out=$($Q -f "$1" 2>&1); echo "$out" | grep -E '^ *(PASS|FAIL)|ERROR'
! echo "$out" | grep -qE '^ *FAIL|ERROR'
