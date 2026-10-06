import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pipeline = readFileSync(new URL('../../.gitlab-ci.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const circle = readFileSync(new URL('../../.circleci/config.yml', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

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

test('MR approval job depends on application and database validation, not Sonar diagnostics', () => {
  assert.match(pipeline, /needs:\s*\[validate_application,\s*validate_database\]/);
  assert.doesNotMatch(pipeline, /validate_sonar|sonar-gate/);
});

test('delivery jobs and credential separation remain configured', () => {
  assert.match(pipeline, /migrate_dev:/);
  assert.match(pipeline, /deliver_dev:/);
  assert.match(pipeline, /prepare_prod:/);
  assert.match(pipeline, /deliver_prod:/);
  const deliveryJobs = pipeline.slice(pipeline.indexOf('.delivery:'));
  assert.doesNotMatch(deliveryJobs, /SONARQUBE/);
});

test('MR jobs contain no config decryption or production deployment credentials', () => {
  const mrJobs = pipeline.slice(pipeline.indexOf('check_approval:'), pipeline.indexOf('migrate_dev:'));
  assert.match(mrJobs, /validate_application:/);
  assert.doesNotMatch(mrJobs, /SOPS_AGE_KEY|VERCEL_TOKEN|PROD_/);
});

test('CircleCI pilot validates exact checkout, app and isolated database without credentials', () => {
  assert.match(circle, /application-validation:/);
  assert.match(circle, /database-validation:/);
  assert.match(circle, /test "\$actual" = "\$CIRCLE_SHA1"/);
  assert.match(circle, /pnpm install --frozen-lockfile/);
  assert.match(circle, /pnpm check/);
  assert.match(circle, /check-history\.mjs develop main/);
  assert.match(circle, /postgres:16\.15-bookworm/);
  assert.match(circle, /scripts\/db\/test-isolated\.sh/);
  assert.match(circle, /resource_class: small/);
  assert.match(circle, /gitlab\.type == "merge_request"/);
  assert.doesNotMatch(circle, /GITLAB_API_TOKEN|DATABASE_URL|MIGRATION_DATABASE_URL|SOPS_AGE_KEY|VERCEL_TOKEN|SUPABASE_SERVICE_ROLE_KEY/);
});
