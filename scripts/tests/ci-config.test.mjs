import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const pipeline = readFileSync(new URL('../../.gitlab-ci.yml', import.meta.url), 'utf8');

test('MR validation is frozen and current-head checked without schema-write credentials', () => {
  assert.match(pipeline, /CI_PIPELINE_SOURCE == "merge_request_event"/);
  assert.match(pipeline, /pnpm install --frozen-lockfile/);
  assert.match(pipeline, /node scripts\/ci\/assert-current-head\.mjs\n    - pnpm check\n    - node scripts\/ci\/assert-current-head\.mjs/);
  const mrJobs = pipeline.slice(pipeline.indexOf('check_approval:'), pipeline.indexOf('apply_dev_migrations:'));
  assert.doesNotMatch(mrJobs, /migrate\.sh\s+apply|MIGRATION_DATABASE_URL|SUPABASE_SERVICE_ROLE_KEY/);
});

test('DEV migration job is serialized, manual, develop-only, and SQL-change-only', () => {
  const job = pipeline.slice(pipeline.indexOf('apply_dev_migrations:'), pipeline.indexOf('promote_to_main:'));
  assert.match(job, /stage: migrate/);
  assert.match(job, /resource_group: gymsas-dev-schema/);
  assert.match(job, /name: dev-schema/);
  assert.match(job, /when: manual/);
  assert.match(job, /allow_failure: false/);
  assert.match(job, /CI_PIPELINE_SOURCE == "push" && \$CI_COMMIT_BRANCH == "develop"/);
  assert.match(job, /supabase\/migrations\/\*\*\/\*\.sql/);
  assert.match(job, /migrate\.sh apply dev/);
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
  const mrJobs = pipeline.slice(pipeline.indexOf('check_approval:'), pipeline.indexOf('promote_to_main:'));
  assert.match(mrJobs, /validate_application:/);
  assert.doesNotMatch(mrJobs, /SOPS_AGE_KEY|VERCEL_TOKEN|PROD_/);
});
