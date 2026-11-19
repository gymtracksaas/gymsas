#!/usr/bin/env bash
set -euo pipefail

version="$(tr -d '[:space:]' < .supabase-cli-version)"
if [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  printf '%s\n' 'Invalid pinned Supabase CLI version.' >&2
  exit 2
fi

exec pnpm dlx "supabase@${version}" "$@"
