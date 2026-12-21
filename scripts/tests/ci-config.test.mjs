import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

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
