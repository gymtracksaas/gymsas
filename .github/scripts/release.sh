set -euo pipefail
test "$(git rev-parse HEAD)" = "$GITHUB_SHA"
test "$(gh api repos/gymtracksaas/gymsas/commits/main --jq .sha)" = "$GITHUB_SHA"
umask 077
mkdir "$RUNNER_TEMP/release-state"
gh api --paginate repos/gymtracksaas/gymsas/tags?per_page=100 --slurp |
  jq 'flatten | map({name,commit:{id:.commit.sha}})' > "$RUNNER_TEMP/tags.json"
tag_json=$(node --input-type=module -e '
  import { computeNextProdTag } from "./scripts/delivery/prod-rollout.mjs";
  import { readFileSync } from "node:fs";
  console.log(JSON.stringify(computeNextProdTag(JSON.parse(readFileSync(0)), process.env.GITHUB_SHA)));
' < "$RUNNER_TEMP/tags.json")
tag=$(jq -er .tag <<< "$tag_json")
if jq -e .created <<< "$tag_json"; then
  gh api repos/gymtracksaas/gymsas/git/refs -f ref="refs/tags/$tag" -f sha="$GITHUB_SHA" >/dev/null
fi

printf '%s' "$PROD_MIGRATION_CA_PEM_B64" | base64 -d > "$RUNNER_TEMP/prod-ca.pem"
chmod 600 "$RUNNER_TEMP/prod-ca.pem"
trap 'rm -f "$RUNNER_TEMP/prod-ca.pem"' EXIT
sql_json="$(
  GYMTRACK_PROD_CI_APPLY=1 \
  MIGRATION_DATABASE_URL="$PROD_MIGRATION_DATABASE_URL" \
  MIGRATION_CA_FILE="$RUNNER_TEMP/prod-ca.pem" \
  node scripts/db/manual-prod.mjs --ci-apply --release "$tag" --sha "$GITHUB_SHA" --json
)"
boundary="$(node -e "console.log(JSON.parse(process.argv[1]).throughVersion)" "$sql_json")"
DATABASE_URL="$PROD_RUNTIME_DATABASE_URL" \
  node scripts/db/verify-api-runtime.mjs --catalog-version="$boundary"
node -e "
  const fs = require('node:fs');
  const state = {
    tag: process.argv[1],
    sha: process.env.GITHUB_SHA,
    pipelineUrl: process.env.PIPELINE_URL || null,
    sql: JSON.parse(process.argv[2]),
  };
  fs.writeFileSync(process.env.RUNNER_TEMP + '/release-state/release.json', JSON.stringify(state, null, 2));
" "$tag" "$sql_json"

tag="$(node -e "console.log(JSON.parse(require('node:fs').readFileSync(process.env.RUNNER_TEMP + '/release-state/release.json','utf8')).tag)")"
baseline_json="$(node scripts/delivery/prod-rollout.mjs vercel-baseline)"
api_url="$(NO_UPDATE_NOTIFIER=1 VERCEL_ORG_ID="$VERCEL_ORG_ID" VERCEL_PROJECT_ID="$VERCEL_API_PROJECT_ID" vercel deploy --prod --skip-domain --yes --token="$VERCEL_TOKEN" </dev/null | tail -n 1)"
api_dep_json="$(node scripts/delivery/prod-rollout.mjs vercel-deployment --url "$api_url")"
web_url="$(NO_UPDATE_NOTIFIER=1 VERCEL_ORG_ID="$VERCEL_ORG_ID" VERCEL_PROJECT_ID="$VERCEL_WEB_PROJECT_ID" vercel deploy --prod --skip-domain --yes --token="$VERCEL_TOKEN" </dev/null | tail -n 1)"
web_dep_json="$(node scripts/delivery/prod-rollout.mjs vercel-deployment --url "$web_url")"
staged_api_url="$(node -e "console.log(JSON.parse(process.argv[1]).url)" "$api_dep_json")"
staged_web_url="$(node -e "console.log(JSON.parse(process.argv[1]).url)" "$web_dep_json")"
smoke_json="$(node scripts/delivery/prod-rollout.mjs smoke --mode staged --web-url "$staged_web_url" --api-url "$staged_api_url" --tag "$tag")"
node -e "
  const fs = require('node:fs');
  const state = JSON.parse(fs.readFileSync(process.env.RUNNER_TEMP + '/release-state/release.json', 'utf8'));
  const baseline = JSON.parse(process.argv[1]);
  const apiDep = JSON.parse(process.argv[2]);
  const webDep = JSON.parse(process.argv[3]);
  state.vercel = {
    ...baseline,
    stagedApiId: apiDep.id,
    stagedApiUrl: apiDep.url,
    stagedWebId: webDep.id,
    stagedWebUrl: webDep.url,
  };
  state.stagedSmoke = JSON.parse(process.argv[4]);
  fs.writeFileSync(process.env.RUNNER_TEMP + '/release-state/release.json', JSON.stringify(state, null, 2));
" "$baseline_json" "$api_dep_json" "$web_dep_json" "$smoke_json"

node -e "
  const fs = require('node:fs');
  const state = JSON.parse(fs.readFileSync(process.env.RUNNER_TEMP + '/release-state/release.json', 'utf8'));
  if (!state.stagedSmoke?.passed) throw new Error('Refusing promotion without passing staged smoke.');
"
current_baseline="$(node scripts/delivery/prod-rollout.mjs vercel-baseline)"
node -e "
  const fs = require('node:fs');
  const state = JSON.parse(fs.readFileSync(process.env.RUNNER_TEMP + '/release-state/release.json', 'utf8'));
  const current = JSON.parse(process.argv[1]);
  if (current.webBaselineId !== state.vercel.webBaselineId || current.apiBaselineId !== state.vercel.apiBaselineId) {
    throw new Error('Live production domain baseline drifted before promotion.');
  }
" "$current_baseline"
tag="$(node -e "console.log(JSON.parse(require('node:fs').readFileSync(process.env.RUNNER_TEMP + '/release-state/release.json','utf8')).tag)")"
staged_api_id="$(node -e "console.log(JSON.parse(require('node:fs').readFileSync(process.env.RUNNER_TEMP + '/release-state/release.json','utf8')).vercel.stagedApiId)")"
staged_web_id="$(node -e "console.log(JSON.parse(require('node:fs').readFileSync(process.env.RUNNER_TEMP + '/release-state/release.json','utf8')).vercel.stagedWebId)")"
NO_UPDATE_NOTIFIER=1 VERCEL_ORG_ID="$VERCEL_ORG_ID" VERCEL_PROJECT_ID="$VERCEL_API_PROJECT_ID" vercel promote "$staged_api_id" --yes --token="$VERCEL_TOKEN" </dev/null
node scripts/delivery/prod-rollout.mjs vercel-verify-alias --domain api.gymtrack.space --expected-id "$staged_api_id"
NO_UPDATE_NOTIFIER=1 VERCEL_ORG_ID="$VERCEL_ORG_ID" VERCEL_PROJECT_ID="$VERCEL_WEB_PROJECT_ID" vercel promote "$staged_web_id" --yes --token="$VERCEL_TOKEN" </dev/null
node scripts/delivery/prod-rollout.mjs vercel-verify-alias --domain www.gymtrack.space --expected-id "$staged_web_id"
live_smoke_json="$(node scripts/delivery/prod-rollout.mjs smoke --mode live --tag "$tag")"
node -e "
  const fs = require('node:fs');
  const state = JSON.parse(fs.readFileSync(process.env.RUNNER_TEMP + '/release-state/release.json', 'utf8'));
  state.liveSmoke = JSON.parse(process.argv[1]);
  fs.writeFileSync(process.env.RUNNER_TEMP + '/release-state/release.json', JSON.stringify(state, null, 2));
" "$live_smoke_json"

jq -e '.liveSmoke.passed == true' "$RUNNER_TEMP/release-state/release.json" >/dev/null
gh release create "$tag" --verify-tag --title "GymTrack $tag" --notes "Validated production release $GITHUB_SHA. $PIPELINE_URL"
