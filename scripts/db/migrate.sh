#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
target="${2:-dev}"
if [[ -z "$mode" ]]; then
  printf '%s\n' 'Usage: scripts/db/migrate.sh <list|dry-run|apply> [dev]' >&2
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
  apply)
    if [[ "${CI:-}" != "true" || "${CI_PIPELINE_SOURCE:-}" != "push" || "${CI_COMMIT_BRANCH:-}" != "develop" ]]; then
      printf '%s\n' 'Migration writes are allowed only in the serialized develop CI job.' >&2
      exit 2
    fi
    if [[ "${DEV_MIGRATION_AUTHORIZED:-}" != "true" ]]; then
      printf '%s\n' 'DEV_MIGRATION_AUTHORIZED must be enabled after the restricted migration role is reviewed.' >&2
      exit 2
    fi
    git fetch --no-tags origin refs/heads/develop
    current_develop_sha="$(git rev-parse FETCH_HEAD)"
    if [[ "$current_develop_sha" != "${CI_COMMIT_SHA:-}" ]]; then
      printf '%s\n' 'Refusing migration: this pipeline is not for the current develop head.' >&2
      exit 2
    fi
    ./scripts/db/supabase.sh db push --db-url "$MIGRATION_DATABASE_URL" --dry-run --skip-vault
    git fetch --no-tags origin refs/heads/develop
    if [[ "$(git rev-parse FETCH_HEAD)" != "${CI_COMMIT_SHA:-}" ]]; then
      printf '%s\n' 'Refusing migration: develop changed after the dry run.' >&2
      exit 2
    fi
    exec ./scripts/db/supabase.sh db push --db-url "$MIGRATION_DATABASE_URL" --yes --skip-vault
    ;;
  *)
  printf '%s\n' 'Unknown migration command. Use list, dry-run, or the protected serialized CI apply command.' >&2
  exit 2
  ;;
esac
