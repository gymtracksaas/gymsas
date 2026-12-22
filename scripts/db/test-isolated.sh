#!/usr/bin/env bash
set -euo pipefail
part=all
if [[ "${1:-}" == --part=* ]]; then
  part="${1#--part=}"
  shift
  if [[ "$part" != suites && "$part" != policies ]] || (( $# > 0 )); then
    printf '%s\n' 'Usage: test-isolated.sh [--part=suites|--part=policies | <test files and Vitest options>]' >&2
    exit 1
  fi
fi

is_pg17_bin() {
  local directory="$1" program version
  for program in initdb pg_ctl; do
    [[ -x "$directory/$program" ]] || return 1
    version="$("$directory/$program" --version)" || return 1
    [[ "$version" =~ [[:space:]]17([.]|[[:space:]]|$) ]] || return 1
  done
}

pg_bin="${GYMTRACK_TEST_PG_BIN:-}"
if [[ -n "$pg_bin" ]]; then
  if ! is_pg17_bin "$pg_bin"; then
    printf 'GYMTRACK_TEST_PG_BIN must contain executable PostgreSQL 17 initdb and pg_ctl: %s\n' "$pg_bin" >&2
    exit 1
  fi
else
  IFS=: read -r -a path_dirs <<< "$PATH"
  for directory in "${path_dirs[@]}" /usr/lib/postgresql/17/bin /opt/homebrew/opt/postgresql@17/bin /usr/local/opt/postgresql@17/bin /usr/pgsql-17/bin /opt/local/lib/postgresql17/bin; do
    [[ -n "$directory" ]] || continue
    if is_pg17_bin "$directory"; then
      pg_bin="$directory"
      break
    fi
  done
  if [[ -z "$pg_bin" ]]; then
    printf '%s\n' 'PostgreSQL 17 initdb and pg_ctl were not found together in standard locations or on PATH. Install PostgreSQL 17 or set GYMTRACK_TEST_PG_BIN to its bin directory.' >&2
    exit 1
  fi
fi
pg_run=()
if [[ "$(id -u)" == "0" ]]; then pg_run=(runuser -u postgres --); fi

run_phase() (
  local phase="$1"
  shift
  local -a locale_flags=()
  local cluster_root=/tmp
  if [[ "$phase" == template ]]; then
    locale_flags=(--no-locale -E UTF8)
    cluster_root="${TMPDIR:-/tmp}"
  fi

  local shm_available
  if [[ "$phase" == template && -d /dev/shm && -w /dev/shm ]] &&
     shm_available="$(df -Pk /dev/shm | awk 'NR == 2 {print $4}')" &&
     [[ "$shm_available" =~ ^[0-9]+$ ]] && (( shm_available >= 1048576 )); then
    cluster="$(mktemp -d /dev/shm/gymtrack-rls.XXXXXX)" ||
      cluster="$(mktemp -d "$cluster_root/gymtrack-rls.XXXXXX")"
  else
    cluster="$(mktemp -d "$cluster_root/gymtrack-rls.XXXXXX")"
  fi

  cluster_initialized=0
  cluster_start_attempted=0
  exit_status=0
  cluster_state=unknown
  cluster_reason=''
  stop_status=0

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

  cleanup() {
    exit_status=$?
    trap - EXIT
    local cleanup_ok=1
    if (( cluster_initialized == 0 )); then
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
      exit_status=1
    fi
    exit "$exit_status"
  }

  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if (( ${#pg_run[@]} > 0 )); then chown postgres:postgres "$cluster"; fi
  "${pg_run[@]}" "$pg_bin/initdb" -D "$cluster/data" -U postgres -A trust --no-sync "${locale_flags[@]}" >"$cluster/init.log"
  cluster_initialized=1
  cluster_start_attempted=1
  "${pg_run[@]}" "$pg_bin/pg_ctl" -D "$cluster/data" -l "$cluster/server.log" -o "-h 127.0.0.1 -p 55440 -k \"$cluster\" -c fsync=off -c synchronous_commit=off -c full_page_writes=off -c shared_buffers=256MB" -w start >/dev/null

  export GYMTRACK_TEST_DATABASE_SOCKET="$cluster"
  export GYMTRACK_TEST_DATABASE_PORT=55440
  unset GYMTRACK_TEST_DATABASE_TEMPLATE
  if [[ "$phase" == template ]]; then
    export GYMTRACK_TEST_DATABASE_TEMPLATE=template_gymtrack
    node apps/api/test/support/customer-template.mjs build
  fi

  if (( $# > 0 )); then
    local -a phase_options=()
    if [[ "$phase" == template ]]; then phase_options=(--exclude "**/$security_file"); fi
    pnpm --filter api exec node ../../scripts/dev/run-vitest-files.mjs run --config vitest.config.database.ts "${phase_options[@]}" "$@"
  else
    pnpm --filter api exec vitest run --config vitest.config.database.ts "${suite_excludes[@]}"
  fi

  if [[ "$phase" == template ]]; then
    node apps/api/test/support/customer-template.mjs verify
  fi
)

export GYMTRACK_TEST_PG_BIN="$pg_bin"
security_file=database-security.integration.test.ts
policy_comparison_file=rls-initplan-parity.integration.test.ts
suite_excludes=(--exclude "**/$security_file")
if [[ "$part" == suites ]]; then suite_excludes+=(--exclude "**/$policy_comparison_file"); fi
if (( $# == 0 )); then
  if [[ "$part" == policies ]]; then
    run_phase template "test/$policy_comparison_file"
  else
    run_phase template
  fi
  if [[ "$part" != suites ]]; then
    run_phase security "test/$security_file"
    GYMTRACK_CUSTOMER_TEST_PG_BIN="$pg_bin" node --test scripts/db/customer-database.test.mjs
    GYMTRACK_CUSTOMER_TEST_PG_BIN="$pg_bin" node --test --test-name-pattern "^the PROD (rehearsal|runner)|^a history row that cannot be written" scripts/db/cutover-apply.test.mjs
  fi
else
  template_files=()
  security_files=()
  vitest_options=()
  for argument in "$@"; do
    case "$argument" in
      "$security_file"|*/"$security_file") security_files+=("${argument#apps/api/}") ;;
      *.integration.test.ts) template_files+=("${argument#apps/api/}") ;;
      *) vitest_options+=("$argument") ;;
    esac
  done
  if (( ${#template_files[@]} > 0 || ${#security_files[@]} == 0 )); then
    run_phase template "${template_files[@]}" "${vitest_options[@]}"
  fi
  if (( ${#security_files[@]} > 0 )); then
    run_phase security "${security_files[@]}" "${vitest_options[@]}"
  fi
fi
