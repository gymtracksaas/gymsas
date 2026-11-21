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
cluster="$(mktemp -d "${TMPDIR:-/tmp}/gymtrack-rls.XXXXXX")"
if [[ "$(id -u)" == "0" ]]; then chown postgres:postgres "$cluster"; fi

# Cleanup state. The owned cluster directory is removed only when the server
# is confirmed stopped, or when it was never started; a failed or unknown
# shutdown keeps the data and the logs so an operator can inspect them.
cluster_initialized=0
cluster_start_attempted=0
cleanup_done=0
exit_status=0
cluster_state=unknown
cluster_reason=''
stop_status=0

# pg_ctl status settles the state of the owned server: 0 means running, 3
# means confirmed stopped and 4 means there is no data directory. Every
# other outcome is unknown, and an unknown state never authorizes a removal.
inspect_cluster() {
  local output status_code
  if output="$("${pg_run[@]}" "$pg_bin/pg_ctl" -D "$cluster/data" status 2>&1)"; then
    status_code=0
  else
    status_code=$?
  fi
  case "$status_code" in
    0)
      cluster_state=running
      cluster_reason='the server is still running'
      ;;
    3)
      cluster_state=stopped
      cluster_reason=''
      ;;
    4)
      cluster_state=unknown
      cluster_reason='pg_ctl could not access the data directory (exit status 4)'
      ;;
    *)
      cluster_state=unknown
      cluster_reason="pg_ctl status exited with ${status_code}: ${output}"
      ;;
  esac
}

# Ask the owned server to stop. The exit status is recorded but not trusted:
# only a status check afterwards confirms the shutdown.
stop_cluster() {
  local output status_code
  if output="$("${pg_run[@]}" "$pg_bin/pg_ctl" -D "$cluster/data" -m immediate -w stop 2>&1)"; then
    stop_status=0
  else
    status_code=$?
    stop_status=$status_code
  fi
}

remove_cluster() {
  rm -rf -- "$cluster"
}

# Runs once per script, either from the explicit call at the end or from the
# EXIT trap. The second entry is a no-op that keeps the pending exit status,
# so a repeated cleanup never removes a directory twice or hides a failure.
cleanup() {
  exit_status=$?
  trap - EXIT
  if (( cleanup_done == 1 )); then
    exit "$exit_status"
  fi
  cleanup_done=1
  local cleanup_ok=1
  if (( cluster_initialized == 0 )); then
    # Initialization never completed, so no server can own this directory.
    if ! remove_cluster; then
      cleanup_ok=0
      printf 'Isolated cluster cleanup failed for %s; inspect the directory before removing it.\n' "$cluster" >&2
    fi
  else
    inspect_cluster
    if [[ "$cluster_state" == running ]]; then
      stop_cluster
      inspect_cluster
    fi
    if [[ "$cluster_state" == stopped ]]; then
      if ! remove_cluster; then
        cleanup_ok=0
        printf 'Isolated cluster cleanup failed for %s; inspect the directory before removing it.\n' "$cluster" >&2
      fi
    else
      cleanup_ok=0
      if [[ "$cluster_state" == running ]] && (( stop_status != 0 )); then
        cluster_reason="pg_ctl stop exited with ${stop_status} and the server is still running"
      fi
      if (( cluster_start_attempted == 1 )) && [[ "$cluster_state" == running ]]; then
        cluster_reason="${cluster_reason}; a server was started in this directory and may still own it"
      fi
      printf 'Isolated cluster at %s was not confirmed stopped (%s); its directory and logs were kept for inspection.\n' "$cluster" "$cluster_reason" >&2
    fi
  fi
  if (( cleanup_ok == 0 )) && (( exit_status == 0 )); then
    # The checks succeeded, so the cleanup failure is the only failure left
    # to report; an earlier failure keeps its own status.
    exit_status=1
  fi
  exit "$exit_status"
}

trap cleanup EXIT
"${pg_run[@]}" "$pg_bin/initdb" -D "$cluster/data" -U postgres -A trust --no-sync >"$cluster/init.log"
cluster_initialized=1
cluster_start_attempted=1
"${pg_run[@]}" "$pg_bin/pg_ctl" -D "$cluster/data" -l "$cluster/server.log" -o "-h 127.0.0.1 -p 55440 -k $cluster -c fsync=off -c synchronous_commit=off -c full_page_writes=off" start >/dev/null
export GYMTRACK_TEST_PG_BIN="$pg_bin"
if (( $# == 0 )); then
  GYMTRACK_TEST_DATABASE_SOCKET="$cluster" pnpm --filter api exec vitest run --config vitest.config.database.ts
  GYMTRACK_CUSTOMER_TEST_PG_BIN="$pg_bin" node --test scripts/db/customer-database.test.mjs
  GYMTRACK_CUSTOMER_TEST_PG_BIN="$pg_bin" node --test --test-name-pattern "^the PROD (rehearsal|runner)|^a history row that cannot be written" scripts/db/cutover-apply.test.mjs
else
  GYMTRACK_TEST_DATABASE_SOCKET="$cluster" pnpm --filter api exec node ../../scripts/dev/run-vitest-files.mjs run --config vitest.config.database.ts "$@"
fi
cleanup
