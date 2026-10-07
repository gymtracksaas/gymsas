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

test('MR approval timestamp check is documented as insufficient revision evidence', () => {
  // approved_at > CI_COMMIT_TIMESTAMP is only a heuristic because the commit
  // timestamp is author-controlled and the approval API does not bind it to
  // this SHA. Keep the limitation visible until a trusted controller replaces it.
  assert.match(pipeline, /commit_epoch=/);
  assert.match(pipeline, /CI_COMMIT_TIMESTAMP/);
  assert.match(pipeline, /fromdateiso8601/);
  assert.match(pipeline, /\.approved_at != null/);
  assert.match(pipeline, /fresh_approval_count/);
  const shipping = readFileSync(new URL('../../docs/agents/git-ci-shipping.md', import.meta.url), 'utf8');
  assert.match(shipping, /commit timestamps are author-controlled and do not bind approval to a revision/);
  assert.doesNotMatch(pipeline, /approved_sha|approval_commit_sha/);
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

test('CircleCI caches only the pnpm store for untrusted branch validation', () => {
  assert.match(circle, /pnpm config set store-dir \/tmp\/pnpm-store/);
  assert.match(circle, /pnpm-v1-untrusted-\{\{ \.Branch \}\}-linux-\{\{ arch \}\}-node24\.18\.0-pnpm11\.15\.0-\{\{ checksum "package\.json" \}\}-\{\{ checksum "pnpm-lock\.yaml" \}\}/);
  assert.equal((circle.match(/restore_cache:/g) ?? []).length, 2);
  assert.equal((circle.match(/save_cache:/g) ?? []).length, 1);
  const pilotWorkflow = circle.slice(circle.indexOf('pilot-validation:'), circle.indexOf('protected-branch-validation:'));
  assert.match(pilotWorkflow, /application-validation:[\s\S]*?untrusted_cache: true/);
  assert.match(pilotWorkflow, /database-validation:[\s\S]*?untrusted_cache: true/);
  const protectedWorkflow = circle.slice(circle.indexOf('protected-branch-validation:'));
  assert.doesNotMatch(protectedWorkflow, /untrusted_cache: true/);
  assert.doesNotMatch(circle, /node_modules/);
  assert.match(circle, /when:\n\s+condition: << parameters\.untrusted_cache >>\n\s+steps:\n\s+- restore_cache:/);
  assert.match(circle, /when:\n\s+condition: << parameters\.untrusted_cache >>\n\s+steps:\n\s+- save_cache:/);
});

test('MR jobs contain no config decryption or production deployment credentials', () => {
  const mrJobs = pipeline.slice(pipeline.indexOf('check_approval:'), pipeline.indexOf('migrate_dev:'));
  assert.match(mrJobs, /validate_application:/);
  assert.doesNotMatch(mrJobs, /SOPS_AGE_KEY|VERCEL_TOKEN|PROD_/);
});

test('CircleCI validates exact checkout, app and isolated database without credentials', () => {
  assert.match(circle, /application-validation:/);
  assert.match(circle, /database-validation:/);
  assert.match(circle, /test "\$actual" = "\$CIRCLE_SHA1"/);
  assert.match(circle, /pnpm install --frozen-lockfile/);
  assert.match(circle, /pnpm check/);
  assert.match(circle, /check-history\.mjs develop main/);
  assert.match(circle, /postgres:16\.15-bookworm/);
  assert.match(circle, /scripts\/db\/test-isolated\.sh/);
  assert.match(circle, /resource_class: small/);
  assert.doesNotMatch(circle, /GITLAB_API_TOKEN|DATABASE_URL|MIGRATION_DATABASE_URL|SOPS_AGE_KEY|VERCEL_TOKEN|SUPABASE_SERVICE_ROLE_KEY/);
});

test('CircleCI database job installs checkout tools before checkout', () => {
  const databaseJob = circle.slice(circle.indexOf('database-validation:'), circle.indexOf('\nworkflows:'));
  assert.match(databaseJob, /resource_class: small\n\s+working_directory: \/workspace\/gymtrack\n\s+steps:/);
  assert.match(databaseJob, /steps:\n\s+- run:\n\s+name: Install checkout tools\n\s+command: \|\n\s+set -eu\n\s+apt-get update -qq\n\s+apt-get install -y -qq git openssh-client ca-certificates\n\s+- checkout\n\s+- run:\n\s+name: Verify checkout revision/);
});

test('CircleCI routes branch pushes once and excludes tags', () => {
  const workflowSource = circle.slice(circle.indexOf('workflows:'));
  const pilotWorkflow = workflowSource.slice(workflowSource.indexOf('pilot-validation:'), workflowSource.indexOf('protected-branch-validation:'));
  const protectedWorkflow = workflowSource.slice(workflowSource.indexOf('protected-branch-validation:'));

  assert.match(pilotWorkflow, /equal: \[push, << pipeline\.trigger_parameters\.gitlab\.type >>\]/);
  assert.match(pilotWorkflow, /equal: \['', << pipeline\.git\.tag >>\]/);
  assert.match(pilotWorkflow, /- not:\n\s+or:\n\s+- equal: \[develop, << pipeline\.git\.branch >>\]/);
  assert.match(pilotWorkflow, /- equal: \[main, << pipeline\.git\.branch >>\]/);
  assert.match(pilotWorkflow, /- application-validation:\n\s+untrusted_cache: true/);
  assert.match(pilotWorkflow, /- database-validation:\n\s+untrusted_cache: true/);
  assert.match(protectedWorkflow, /equal: \[push, << pipeline\.trigger_parameters\.gitlab\.type >>\]/);
  assert.match(protectedWorkflow, /equal: \['', << pipeline\.git\.tag >>\]/);
  assert.match(protectedWorkflow, /- equal: \[develop, << pipeline\.git\.branch >>\]/);
  assert.match(protectedWorkflow, /- equal: \[main, << pipeline\.git\.branch >>\]/);
  assert.match(protectedWorkflow, /- application-validation\n\s+- database-validation/);
  assert.doesNotMatch(protectedWorkflow, /untrusted_cache: true/);

  const route = (eventType, branch, tag = '') => ({
    pilot: eventType === 'push' && tag === '' && !['develop', 'main'].includes(branch),
    protected: eventType === 'push' && tag === '' && ['develop', 'main'].includes(branch),
  });
  for (const [eventType, branch, tag, expected] of [
    ['push', 'chore/45-developer_platform_readiness_and_quality_gates', '', { pilot: true, protected: false }],
    ['push', 'feature/unrelated', '', { pilot: true, protected: false }],
    ['push', 'develop', '', { pilot: false, protected: true }],
    ['push', 'main', '', { pilot: false, protected: true }],
    ['tag', '', 'v1.2.3', { pilot: false, protected: false }],
    ['tag', 'develop', 'v1.2.3', { pilot: false, protected: false }],
    ['push', 'develop', 'v1.2.3', { pilot: false, protected: false }],
  ]) {
    const selected = route(eventType, branch, tag);
    assert.deepEqual(selected, expected, `${eventType} on ${branch}`);
    assert.notEqual(selected.pilot && selected.protected, true, `${eventType} on ${branch} selected both workflows`);
  }
});
