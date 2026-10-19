#!/usr/bin/env bash
# GYM-90 local browser acceptance.
#
# Builds the API and the web application against the local loopback origins
# the harness serves, then runs the Member permission browser suite. No hosted
# credential, shared DEV database or service-role key is involved: the
# disposable database and the local auth server are started by the suite.
set -euo pipefail

# tests/e2e/member-permissions/run.sh -> the repository root is three levels up.
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
cd "$root"

auth_url="http://127.0.0.1:5599"
api_url="http://127.0.0.1:5601"
web_url="http://127.0.0.1:5600"

# NEXT_PUBLIC_* values are inlined into the browser bundle at build time, so
# the build and the harness must agree on these origins.
export NEXT_PUBLIC_SUPABASE_URL="$auth_url"
export NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY="local-fixture-publishable-key"
export NEXT_PUBLIC_API_URL="$api_url"

printf '%s\n' 'Building the API and web application for the local acceptance run...'
pnpm build:api
pnpm build:web

printf '%s\n' 'Running the GYM-90 Member browser acceptance...'
# The config path is absolute: the runner must not depend on Playwright
# discovering the config relative to the current directory.
pnpm exec playwright test --config "$root/playwright.config.ts" --project=chromium-member-permissions
