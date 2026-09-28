import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pipeline = readFileSync(new URL('../../.gitlab-ci.yml', import.meta.url), 'utf8');

test('MR application validation is frozen, current-head checked, and has no schema-write job', () => {
  assert.match(pipeline, /CI_PIPELINE_SOURCE == "merge_request_event"/);
  assert.match(pipeline, /pnpm install --frozen-lockfile/);
  assert.match(pipeline, /node scripts\\/ci\\/assert-current-head\\.mjs\\n    - pnpm check\\n    - node scripts\\/ci\\/assert-current-head\\.mjs/);
  assert.doesNotMatch(pipeline, /migrate\\.sh\\s+apply|MIGRATION_DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY/);
});

test('MR approval job requires one reviewer other than author on the current head and fails closed', () => {
  assert.match(pipeline, /check_approval:/);
  assert.match(pipeline, /CI_MERGE_REQUEST_TARGET_BRANCH_NAME == "main"/);
  assert.match(pipeline, /if \[ -z "\\$\{GITLAB_API_TOKEN:-\}" \]/);
  assert.match(pipeline, /\\.sha == \\$sha/);
  assert.match(pipeline, /select\\(\\.user\\.id != \\$author\\)/);
  assert.doesNotMatch(pipeline, /cat response\\.json|Token present:|echo "API response/);
});

test('MR validation contains no config decryption or direct deploy tokens', () => {
  assert.doesNotMatch(pipeline, /SOPS_AGE_KEY|VERCEL_TOKEN|PROD_/);
});
