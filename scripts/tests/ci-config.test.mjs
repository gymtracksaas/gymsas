import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pipeline = readFileSync(new URL('../../.gitlab-ci.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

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

test('MR approval job rejects approvals that predate the current head commit', () => {
  // A green check_approval must not bless a stale approval from before the
  // latest commit. The job compares each independent approver's approved_at
  // against CI_COMMIT_TIMESTAMP and fails closed when none postdate it.
  assert.match(pipeline, /commit_epoch=/);
  assert.match(pipeline, /CI_COMMIT_TIMESTAMP/);
  assert.match(pipeline, /fromdateiso8601/);
  assert.match(pipeline, /\.approved_at != null/);
  assert.match(pipeline, /fresh_approval_count/);
  assert.match(pipeline, /must postdate the current MR head commit/);
});

test('MR approval job requires all verify jobs including validate_sonar', () => {
  assert.match(pipeline, /needs:\s*\[validate_application,\s*validate_database,\s*validate_sonar\]/);
});

test('validate_sonar is MR-only, fail-closed, has no package install or delivery secrets', () => {
  const mrJobs = pipeline.slice(pipeline.indexOf('check_approval:'), pipeline.indexOf('migrate_dev:'));
  assert.match(mrJobs, /validate_sonar:/);
  assert.match(mrJobs, /stage:\s*verify/);
  assert.match(mrJobs, /image:\s*node:24\.18\.0-bookworm/);
  assert.match(mrJobs, /timeout:\s*12m/);
  assert.match(mrJobs, /interruptible:\s*true/);
  assert.match(mrJobs, /allow_failure:\s*false/);
  assert.match(mrJobs, /script:\s*\n\s*-\s*node scripts\/ci\/sonar-gate\.mjs/);
  assert.match(mrJobs, /rules:\s*\n\s*-\s*if:\s*'\$CI_PIPELINE_SOURCE == "merge_request_event"'/);
  assert.doesNotMatch(mrJobs, /validate_sonar:[\s\S]*?(?:pnpm install|SOPS_AGE_KEY|VERCEL_TOKEN|MIGRATION_DATABASE_URL)/);
});

test('delivery jobs never depend on MR-only validate_sonar', () => {
  const deliveryJobs = pipeline.slice(pipeline.indexOf('.delivery:'));
  assert.doesNotMatch(deliveryJobs, /validate_sonar/);
});

test('MR jobs contain no config decryption or production deployment credentials', () => {
  const mrJobs = pipeline.slice(pipeline.indexOf('check_approval:'), pipeline.indexOf('migrate_dev:'));
  assert.match(mrJobs, /validate_application:/);
  assert.doesNotMatch(mrJobs, /SOPS_AGE_KEY|VERCEL_TOKEN|PROD_/);
});
