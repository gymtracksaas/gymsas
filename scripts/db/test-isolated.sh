#!/usr/bin/env bash
set -euo pipefail
# Disposable loopback-only PostgreSQL; never reads hosted credentials.
pg_bin="${GYMTRACK_TEST_PG_BIN:-/usr/lib/postgresql/17/bin}"
for command in initdb pg_ctl; do
  if [[ ! -x "$pg_bin/$command" ]]; then
    printf '%s\n' 'Isolated PostgreSQL binaries unavailable; real DB gate pending.' >&2
    exit 1
  fi
done
pg_run=()
if [[ "$(id -u)" == "0" ]]; then pg_run=(runuser -u postgres --); fi
cluster="$(mktemp -d /tmp/gymtrack-rls.XXXXXX)"
if [[ "$(id -u)" == "0" ]]; then chown postgres:postgres "$cluster"; fi
cleanup() {
  "${pg_run[@]}" "$pg_bin/pg_ctl" -D "$cluster/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$cluster"
}
trap cleanup EXIT
"${pg_run[@]}" "$pg_bin/initdb" -D "$cluster/data" -U postgres -A trust >"$cluster/init.log"
"${pg_run[@]}" "$pg_bin/pg_ctl" -D "$cluster/data" -l "$cluster/server.log" -o "-h 127.0.0.1 -p 55440 -k $cluster" start >/dev/null
# vitest.config.database.ts includes every test/*.integration.test.ts file, so
# this also runs the customer-domain scope suite, which builds its own
# disposable loopback cluster on a separate free port and needs no shared socket.
export GYMTRACK_TEST_PG_BIN="$pg_bin"
GYMTRACK_TEST_DATABASE_SOCKET="$cluster" pnpm --filter api exec vitest run --config vitest.config.database.ts
GYMTRACK_CUSTOMER_TEST_PG_BIN="$pg_bin" node --test scripts/db/customer-database.test.mjs
