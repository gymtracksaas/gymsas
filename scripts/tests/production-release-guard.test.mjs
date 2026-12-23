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

const workflow = yaml('../../.github/workflows/release.yml');
const production = workflow.jobs.production;
const productionIf = production.if;
const phaseSteps = production.steps.filter(({ run }) => run?.startsWith('node scripts/delivery/release.mjs '));
const phaseOf = ({ run }) => run.split(' ').at(-1);
const phaseStep = (name) => phaseSteps.find((step) => phaseOf(step) === name);

test('production job stays behind release-gate and matches the GitHub-only guard expression', () => {
  assert.equal(workflow.jobs.production.needs, 'release-gate');
  assert.equal(
    productionIf,
    "github.repository == 'gymtracksaas/gymsas' && github.event_name == 'push' && github.ref == 'refs/heads/main' && vars.PRODUCTION_ENABLED == 'true' && github.actor != 'dependabot[bot]'",
  );
});

test('workflow triggers do not run production from pull_request, schedule, or workflow_dispatch', () => {
  const triggers = workflow.on ?? workflow.true;
  assert.deepEqual(Object.keys(triggers).sort(), ['pull_request', 'push']);
  assert.equal(productionJobWouldRun({ eventName: 'pull_request', ref: 'refs/pull/1/merge' }), false);
  assert.equal(productionJobWouldRun({ eventName: 'schedule', ref: 'refs/heads/main' }), false);
  assert.equal(productionJobWouldRun({ eventName: 'workflow_dispatch', ref: 'refs/heads/main' }), false);
  assert.equal(productionJobWouldRun({ ref: 'refs/heads/develop' }), false);
  assert.equal(productionJobWouldRun({ repository: 'evil/gymsas' }), false);
});

test('one production job runs the release phases in order behind one approval', () => {
  assert.equal(production.environment, 'production');
  assert.deepEqual(production.concurrency, { group: 'gymtrack-production', 'cancel-in-progress': false });
  assert.deepEqual(phaseSteps.map(phaseOf), [
    'check', 'stage', 'backup', 'migrate', 'test-staged', 'promote', 'test-live', 'publish', 'restore', 'report',
  ]);
  for (const name of ['stage', 'backup', 'migrate', 'test-staged', 'promote']) {
    assert.equal(phaseStep(name).if, "steps.check.outputs.live != 'true'", name);
  }
  for (const name of ['check', 'test-live', 'publish']) assert.equal(phaseStep(name).if, undefined, name);
  assert.equal(phaseStep('restore').if, '${{ !success() }}');
  assert.equal(phaseStep('report').if, 'always()');
  const minutes = phaseSteps.reduce((total, step) => total + step['timeout-minutes'], 0);
  assert.ok(minutes <= production['timeout-minutes'], 'a slow step must leave time to restore and report');
});

test('each step receives only the secrets it needs and the first step checks all of them', () => {
  const secretsOf = (step) => Object.keys(step.env ?? {}).filter((name) => name !== 'GH_TOKEN');
  assert.deepEqual(secretsOf(phaseStep('check')).sort(), [...PRODUCTION_SECRET_NAMES].sort());
  for (const step of production.steps) {
    for (const [name, value] of Object.entries(step.env ?? {})) {
      assert.equal(value, name === 'GH_TOKEN' ? '${{ github.token }}' : `\${{ secrets.${name} }}`, step.name);
    }
    if (!phaseSteps.includes(step)) assert.deepEqual(secretsOf(step), []);
  }
  assert.deepEqual(Object.keys(production.env), ['PIPELINE_URL']);
  const holders = (secret) => phaseSteps.filter((step) => secretsOf(step).includes(secret)).map(phaseOf);
  assert.deepEqual(holders('PROD_MIGRATION_DATABASE_URL'), ['check', 'backup', 'migrate']);
  assert.deepEqual(holders('OPS_TOKEN'), ['check', 'backup', 'report']);
  assert.deepEqual(holders('PROD_SMOKE_STAFF_PASSWORD'), ['check', 'test-staged', 'test-live']);
  assert.deepEqual(holders('VERCEL_TOKEN'), ['check', 'stage', 'promote', 'test-live', 'restore']);
});
