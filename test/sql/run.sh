#!/usr/bin/env bash
# Spin up a throwaway Postgres, load the migrations 069 depends on, apply 069,
# and run its assertions. Leaves nothing behind.
#
# Postgres refuses to run as root, so this runs the cluster as `pgtest`.
set -euo pipefail
cd "$(dirname "$0")/../.."
PGBIN=${PGBIN:-/usr/lib/postgresql/16/bin}
D=${D:-/tmp/pgtest069}
PORT=${PORT:-55069}

id pgtest >/dev/null 2>&1 || useradd -m pgtest
# Stop anything left from a previous run BEFORE deleting the data directory —
# removing it out from under a live postmaster leaves the port held and the
# next start fails with no useful message.
su pgtest -c "$PGBIN/pg_ctl -D $D/data stop -m immediate" >/dev/null 2>&1 || true
pkill -u pgtest -f "postgres .*-p $PORT" >/dev/null 2>&1 || true
sleep 1
rm -rf "$D"; mkdir -p "$D"; chown pgtest:pgtest "$D"
su pgtest -c "$PGBIN/initdb -D $D/data -A trust -U postgres" >/dev/null 2>&1
if ! su pgtest -c "$PGBIN/pg_ctl -D $D/data -o '-p $PORT -k $D' -l $D/log start" >/dev/null 2>&1; then
  echo "postgres failed to start:"; tail -5 "$D/log" 2>/dev/null; exit 1
fi
sleep 3
trap "su pgtest -c '$PGBIN/pg_ctl -D $D/data stop' >/dev/null 2>&1 || true" EXIT

P="psql -h $D -p $PORT -U postgres -q -v ON_ERROR_STOP=1"
# Supabase's roles and an auth.uid() driven by a session setting, so the test
# can act as different people. Everything else is the project's real SQL.
$P -c "CREATE SCHEMA IF NOT EXISTS auth;
  CREATE OR REPLACE FUNCTION auth.uid() RETURNS UUID LANGUAGE sql STABLE AS \$\$
    SELECT NULLIF(current_setting('test.uid', true), '')::uuid \$\$;
  CREATE TABLE IF NOT EXISTS auth.users (id uuid primary key, email text);
  DO \$\$ BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
  END \$\$;
  GRANT USAGE ON SCHEMA public TO authenticated, anon, service_role;
  ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO authenticated, service_role;" >/dev/null

# 069 needs: profiles + the helpers (001/002/013), app_settings (006) and
# competitions (009). 006 is easy to miss — 069's seed INSERT needs it.
for f in 001_schema 002_rls 013_admin_access 006_settings 009_competitions 069_competition_callouts; do
  $P -f "supabase/migrations/$f.sql" >/dev/null 2>&1 || { echo "migration failed: $f"; exit 1; }
done

OUT=$(mktemp)
psql -h "$D" -p $PORT -U postgres -f test/sql/069_callouts.test.sql > "$OUT" 2>&1 || true
grep -o "NOTICE:  ok   .*" "$OUT" | sed 's/NOTICE:  ok   /ok   /'
FAILED=$(grep -oE "FAIL .*|ERROR: .*" "$OUT" | head -3 || true)
echo "--- passed: $(grep -c 'NOTICE:  ok ' "$OUT") ---"
if [ -n "$FAILED" ]; then echo "$FAILED"; exit 1; fi
