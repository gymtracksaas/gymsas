#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
target="${2:-dev}"
if [[ -z "$mode" ]]; then
  printf '%s\n' 'Usage: scripts/db/migrate.sh <list|dry-run> [dev]' >&2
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
  *)
  printf '%s\n' 'Unknown migration command. Use list or dry-run; writes require the authorized serialized integration workflow.' >&2
  exit 2
  ;;
esac
