#!/usr/bin/env bash
# Do not enable tracing: this process receives a migration credential.
set +x
set -euo pipefail

mode="${1:-}"
target="${2:-dev}"
if [[ "$mode" != "list" && "$mode" != "dry-run" && "$mode" != "apply" ]]; then
  printf '%s\n' 'Usage: scripts/db/migrate.sh <list|dry-run|apply> [dev|prod]; writes require the authorized serialized integration workflow.' >&2
  exit 2
fi
if [[ -z "${MIGRATION_DATABASE_URL:-}" ]]; then
  printf '%s\n' 'MIGRATION_DATABASE_URL must be supplied from an approved secret store; runtime credentials are forbidden.' >&2
  exit 2
fi
if [[ "${CI_DEBUG_TRACE:-false}" == "true" || "${CI_DEBUG_SERVICES:-false}" == "true" ]]; then
  printf '%s\n' 'Migration commands prohibit CI debug tracing.' >&2
  exit 2
fi
if [[ "$mode" == "apply" ]]; then
  node scripts/db/write-context.mjs "$target"
  node scripts/ci/assert-current-head.mjs
fi
export GYMTRACK_TARGET_ENV="$target"
node scripts/db/assert-target.mjs "$target"
case "$mode" in
  list) node scripts/db/run-cli.mjs migration list ;;
  dry-run) node scripts/db/run-cli.mjs db push --dry-run --skip-vault ;;
  apply)
    node scripts/db/run-cli.mjs migration list
    node scripts/db/verify-state.mjs before
    node scripts/db/run-cli.mjs db push --dry-run --skip-vault
    node scripts/db/verify-state.mjs before
    node scripts/ci/assert-current-head.mjs
    node scripts/db/run-cli.mjs db push --yes --skip-vault
    node scripts/db/run-cli.mjs migration list
    node scripts/db/verify-state.mjs after
    ;;
esac
