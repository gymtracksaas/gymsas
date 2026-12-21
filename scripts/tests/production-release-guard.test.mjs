import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import {
  PRODUCTION_SECRET_NAMES,
  productionJobWouldRun,
} from '../delivery/release-guards.mjs';

function yaml(path) {
  return JSON.parse(execFileSync('python3', ['-c',
    'import json,sys,yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))',
  ], { input: readFileSync(new URL(path, import.meta.url), 'utf8'), encoding: 'utf8' }));
}

const workflow = yaml('../../.github/workflows/ci.yml');
const releaseScript = readFileSync(new URL('../../.github/scripts/release.sh', import.meta.url), 'utf8')
  .replace(/\r\n/g, '\n');
const productionIf = workflow.jobs.production.if;

test('production job stays behind validation-gate and matches the GitHub-only guard expression', () => {
  assert.equal(workflow.jobs.production.needs, 'validation-gate');
  assert.equal(
    productionIf,
    "github.repository == 'gymtracksaas/gymsas' && github.event_name == 'push' && github.ref == 'refs/heads/main' && vars.PRODUCTION_ENABLED == 'true' && github.actor != 'dependabot[bot]'",
  );
});

test('workflow triggers do not run production from pull_request, schedule, or workflow_dispatch', () => {
  const triggers = workflow.on ?? workflow.true;
  for (const event of ['pull_request', 'schedule', 'workflow_dispatch']) {
    assert.ok(Object.hasOwn(triggers, event), event);
  }
  assert.equal(productionJobWouldRun({ eventName: 'pull_request', ref: 'refs/pull/1/merge' }), false);
  assert.equal(productionJobWouldRun({ eventName: 'schedule', ref: 'refs/heads/main' }), false);
  assert.equal(productionJobWouldRun({ eventName: 'workflow_dispatch', ref: 'refs/heads/main' }), false);
  assert.equal(productionJobWouldRun({ ref: 'refs/heads/develop' }), false);
  assert.equal(productionJobWouldRun({ repository: 'evil/gymsas' }), false);
});

test('release.sh pins checkout SHA to GitHub main and delegates promotion guards to release-guards.mjs', () => {
  assert.match(releaseScript, /^test "\$\(git rev-parse HEAD\)" = "\$GITHUB_SHA"/m);
  assert.match(releaseScript, /gh api repos\/gymtracksaas\/gymsas\/commits\/main --jq \.sha/);
  assert.match(releaseScript, /release-guards\.mjs assert-staged-smoke/);
  assert.match(releaseScript, /release-guards\.mjs assert-baseline-stable/);
  assert.match(releaseScript, /release-guards\.mjs assert-live-smoke/);
  assert.match(releaseScript, /manual-prod\.mjs --ci-apply/);
  assert.doesNotMatch(releaseScript, /CircleCI/);
});

test('production workflow step validates secret presence through release-guards without printing values', () => {
  const step = workflow.jobs.production.steps.find((entry) => entry.name === 'Apply SQL, stage, smoke, promote and publish');
  assert.ok(step?.run?.includes('release-guards.mjs assert-secrets'));
  assert.doesNotMatch(step?.run ?? '', /\becho\b.*secret|print.*TOKEN/i);
  const envKeys = Object.keys(step.env).sort();
  assert.deepEqual(envKeys, [
    'GH_TOKEN', 'PIPELINE_URL', 'PROD_MIGRATION_CA_PEM_B64', 'PROD_MIGRATION_DATABASE_URL', 'PROD_RUNTIME_DATABASE_URL',
    'PROD_SMOKE_OWNER_EMAIL', 'PROD_SMOKE_OWNER_PASSWORD', 'PROD_SUPABASE_PUBLISHABLE_KEY', 'VERCEL_API_PROJECT_ID',
    'VERCEL_API_PROTECTION_BYPASS_SECRET', 'VERCEL_ORG_ID', 'VERCEL_TOKEN', 'VERCEL_WEB_PROJECT_ID',
    'VERCEL_WEB_PROTECTION_BYPASS_SECRET',
  ]);
  for (const name of PRODUCTION_SECRET_NAMES) {
    assert.ok(envKeys.includes(name), name);
  }
});