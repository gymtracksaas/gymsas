#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
target="${2:-dev}"
if [[ -z "$mode" ]]; then
  printf '%s\n' 'Usage: scripts/db/migrate.sh <list|dry-run|apply-local-dev|apply> [dev]' >&2
  exit 2
fi

if [[ -z "${MIGRATION_DATABASE_URL:-}" ]]; then
  printf '%s\n' 'MIGRATION_DATABASE_URL must be supplied from an approved secret store; it is never read from runtime credentials.' >&2
  exit 2
fi

node scripts/db/assert-target.mjs "$target"
case "$mode" in
  list)
    exec ./scripts/db/supabase.sh migration list --db-url "$MIGRATION_DATABASE_URL"
    ;;
  dry-run)
    exec ./scripts/db/supabase.sh db push --db-url "$MIGRATION_DATABASE_URL" --dry-run --skip-vault
    ;;
  apply-local-dev)
  if [[ "$target" != "dev" ]]; then
    printf '%s\n' 'Local apply is allowed for DEV only.' >&2
    exit 2
  fi

  node scripts/db/assert-target.mjs "$target"

  ./scripts/db/supabase.sh migration list \
    --db-url "$MIGRATION_DATABASE_URL"

  ./scripts/db/supabase.sh db push \
    --db-url "$MIGRATION_DATABASE_URL" \
    --dry-run \
    --skip-vault

  ./scripts/db/supabase.sh db push \
    --db-url "$MIGRATION_DATABASE_URL" \
    --yes \
    --skip-vault

  ./scripts/db/supabase.sh migration list \
    --db-url "$MIGRATION_DATABASE_URL"
  ;;
  apply)
    if [[ "${CI_PIPELINE_SOURCE:-}" != "push" || "${CI_COMMIT_BRANCH:-}" != "main" || "${CI:-false}" != "true" ]]; then
      printf '%s\n' 'Schema writes are restricted to a main-branch push pipeline.' >&2
      exit 2
    fi
    node scripts/delivery/assert-current-main.mjs
    ./scripts/db/supabase.sh migration list --db-url "$MIGRATION_DATABASE_URL"
    ./scripts/db/supabase.sh db push --db-url "$MIGRATION_DATABASE_URL" --dry-run --skip-vault
    node scripts/delivery/assert-current-main.mjs
    ./scripts/db/supabase.sh db push --db-url "$MIGRATION_DATABASE_URL" --yes --skip-vault
    ./scripts/db/supabase.sh migration list --db-url "$MIGRATION_DATABASE_URL"
    ;;
  *)
  printf '%s\n' 'Unknown migration command. Use list, dry-run, apply-local-dev, or apply.' >&2
  exit 2
  ;;
esac
