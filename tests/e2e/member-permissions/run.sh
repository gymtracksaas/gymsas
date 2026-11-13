#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$root"

auth_url="http://127.0.0.1:5599"
api_url="http://127.0.0.1:5601"
web_url="http://127.0.0.1:5600"

export NEXT_PUBLIC_SUPABASE_URL="$auth_url"
export NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="local-fixture-publishable-key"
export NEXT_PUBLIC_API_URL="$api_url"

printf '%s\n' 'Building the API and web application for the local acceptance run...'
pnpm build:api
pnpm build:web

printf '%s\n' 'Running the local browser acceptance...'
project_args=(--project=chromium-member-permissions)
for argument in "$@"; do
  if [[ "$argument" == --project || "$argument" == --project=* ]]; then
    project_args=()
    break
  fi
done
pnpm exec playwright test --config "$root/playwright.config.ts" "${project_args[@]}" "$@"
