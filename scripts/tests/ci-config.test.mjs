import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { bashPath } from '../db/bash-path.mjs';

function yaml(path) {
  return JSON.parse(execFileSync('python3', ['-c',
    'import json,sys,yaml; print(json.dumps(yaml.safe_load(sys.stdin.read())))',
  ], { input: readFileSync(new URL(path, import.meta.url), 'utf8'), encoding: 'utf8' }));
}

test('Vercel web and API enable Git deployments only for develop', () => {
  for (const app of ['web', 'api']) {
    const config = JSON.parse(readFileSync(new URL(`../../apps/${app}/vercel.json`, import.meta.url), 'utf8'));
    assert.deepEqual(config.git?.deploymentEnabled, { '**': false, develop: true, main: false }, app);
  }
});

test('Vercel functions run in Frankfurt next to the production Supabase project', () => {
  for (const app of ['web', 'api']) {
    const config = JSON.parse(readFileSync(new URL(`../../apps/${app}/vercel.json`, import.meta.url), 'utf8'));
    assert.deepEqual(config.regions, ['fra1'], app);
  }
});

test('Vercel deploys the API as the single bundle that the browser journeys start', () => {
  const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
  const config = JSON.parse(read('apps/api/vercel.json'));
  const { scripts } = JSON.parse(read('apps/api/package.json'));
  assert.equal(config.framework, null);
  assert.equal(config.buildCommand, 'pnpm run build:vercel');
  assert.equal(scripts['build:vercel'], `${scripts.build} --vercel`);
  assert.match(read('tests/e2e/member-permissions/local-harness.ts'), /apps\/api\/dist\/bundle\/main\.mjs/);
});

test('GitHub validation covers both branches and gates production on main pushes', () => {
  const workflow = yaml('../../.github/workflows/ci.yml');
  const triggers = workflow.on ?? workflow.true;
  for (const event of ['pull_request', 'push']) {
    assert.deepEqual(triggers[event].branches, ['develop', 'main']);
  }
  assert.deepEqual(workflow.permissions, { contents: 'read' });
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job.container, undefined, `${name} must run natively without a container`);
    assert.equal(job['runs-on'], 'ubuntu-24.04', `${name} must use the standard Ubuntu runner`);
  }
  assert.equal(workflow.env.PLAYWRIGHT_BROWSERS_PATH, undefined);
  assert.deepEqual(workflow.jobs['validation-gate'].needs, [
    'plan', 'app-validation', 'delivery-validation', 'database-validation', 'member-browser-validation',
  ]);
  assert.deepEqual(workflow.jobs['validation-gate'].permissions, {
    contents: 'read',
    actions: 'read',
  });
  const production = workflow.jobs.production;
  assert.equal(production.needs, 'validation-gate');
  assert.equal(production.environment, 'production');
  assert.equal(
    production.if,
    "github.repository == 'gymtracksaas/gymsas' && github.event_name == 'push' && github.ref == 'refs/heads/main' && vars.PRODUCTION_ENABLED == 'true' && github.actor != 'dependabot[bot]'",
  );
  const releaseStep = production.steps.find((step) => step.name === 'Apply SQL, stage, smoke, promote and publish');
  assert.match(releaseStep?.run ?? '', /release-guards\.mjs assert-secrets/);
});

test('a failing database suite fails its CI step', () => {
  const workflow = yaml('../../.github/workflows/ci.yml');
  assert.equal(workflow.defaults?.run?.shell, 'bash');
  for (const [name, job] of Object.entries(workflow.jobs)) {
    assert.equal(job.defaults?.run?.shell, undefined, `${name} must keep the workflow shell`);
    for (const step of job.steps ?? []) assert.equal(step.shell, undefined, `${name} must keep the workflow shell`);
  }
  const step = workflow.jobs['database-validation'].steps.find(({ run }) => run?.includes('pnpm test:database'));
  const directory = mkdtempSync(join(tmpdir(), 'ci-step-'));
  try {
    for (const status of [0, 1]) {
      writeFileSync(join(directory, 'pnpm'), `#!/bin/sh\nexit ${status}\n`, { mode: 0o755 });
      const result = spawnSync(bashPath(), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], {
        env: { ...process.env, PATH: `${directory}${delimiter}${process.env.PATH}` },
      });
      assert.equal(result.status, status);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('workflow artifacts are rerun-safe within one workflow run', () => {
  const raw = readFileSync(new URL('../../.github/workflows/ci.yml', import.meta.url), 'utf8');
  assert.doesNotMatch(raw, /run_attempt|GITHUB_RUN_ATTEMPT/);
  const workflow = yaml('../../.github/workflows/ci.yml');
  const steps = Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
  const uploads = steps.filter((step) => step.uses?.startsWith('actions/upload-artifact@'));
  assert.deepEqual(uploads.map((step) => step.with.name).sort(), [
    'auth-api-smoke-${{ github.run_id }}',
    'browser-build-${{ github.run_id }}',
    'member-browser-shard-${{ matrix.shard }}',
  ]);
  for (const step of uploads) assert.equal(step.with.overwrite, true, `${step.name} must overwrite same-run artifacts`);
  const downloads = steps.filter((step) => step.uses?.startsWith('actions/download-artifact@'));
  assert.deepEqual(downloads.map((step) => step.with.name).sort(), [
    'auth-api-smoke-${{ github.run_id }}',
    'browser-build-${{ github.run_id }}',
    'member-browser-shard-1',
    'member-browser-shard-2',
    'member-browser-shard-3',
    'member-browser-shard-4',
  ]);
  for (const step of downloads) {
    assert.equal(step.with['run-id'], '${{ github.run_id }}', `${step.name} must stay scoped to this workflow run`);
  }
  const gate = workflow.jobs['validation-gate'].steps;
  const verifyBrowser = gate.find((step) => step.name === 'Verify every Member browser test passed exactly once');
  assert.match(verifyBrowser?.run ?? '', /\.runId == \$runId/);
  assert.match(verifyBrowser?.run ?? '', /\.sourceSha == \$sha/);
  const verifySmoke = gate.find((step) => step.name === 'Require all discovered Auth and API smoke cases to pass');
  assert.match(verifySmoke?.run ?? '', /\.runId == \$runId/);
  assert.match(verifySmoke?.run ?? '', /\.sourceSha == \$sha/);
});
