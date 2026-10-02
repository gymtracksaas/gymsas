import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pipeline = readFileSync(new URL('../../.gitlab-ci.yml', import.meta.url), 'utf8');

test('MR application validation is frozen, current-head checked, and has no schema-write job', () => {
  assert.match(pipeline, /CI_PIPELINE_SOURCE == "merge_request_event"/);
  assert.match(pipeline, /pnpm install --frozen-lockfile/);
  assert.match(pipeline, /node scripts\/ci\/assert-current-head\.mjs\n    - pnpm check\n    - node scripts\/db\/check-history\.mjs\n    - node scripts\/ci\/assert-current-head\.mjs/);
  const mrJobs = pipeline.slice(pipeline.indexOf('check_approval:'), pipeline.indexOf('migrate_dev:'));
  assert.doesNotMatch(mrJobs, /migrate\.sh\s+apply|MIGRATION_DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY/);
});

test('MR approval job requires one reviewer other than author on current head and fails closed', () => {
  assert.match(pipeline, /check_approval:/);
  assert.match(pipeline, /CI_MERGE_REQUEST_TARGET_BRANCH_NAME == "main"/);
  assert.match(pipeline, /if \[ -z "\$\{GITLAB_API_TOKEN:-\}" \]/);
  assert.match(pipeline, /\.sha == \$sha/);
  assert.match(pipeline, /select\(\.user\.id != \$author\)/);
  assert.doesNotMatch(pipeline, /cat response\.json|Token present:|echo "API response/);
});

test('MR jobs contain no config decryption or production deployment credentials', () => {
  const mrJobs = pipeline.slice(pipeline.indexOf('check_approval:'), pipeline.indexOf('migrate_dev:'));
  assert.match(mrJobs, /validate_application:/);
  assert.doesNotMatch(mrJobs, /SOPS_AGE_KEY|VERCEL_TOKEN|PROD_/);
});
