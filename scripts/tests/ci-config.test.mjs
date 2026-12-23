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

const ci = yaml('../../.github/workflows/ci.yml');
const browser = yaml('../../.github/workflows/browser-tests.yml');
const daily = yaml('../../.github/workflows/daily-browser-tests.yml');
const triggersOf = (workflow) => workflow.on ?? workflow.true;

function runStep(script, { env = {}, commands = {} } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'ci-step-'));
  try {
    for (const [name, body] of Object.entries(commands)) {
      writeFileSync(join(directory, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    }
    const log = join(directory, 'calls.log');
    writeFileSync(log, '');
    const { status } = spawnSync(bashPath(), ['--noprofile', '--norc', '-eo', 'pipefail', '-c', script], {
      env: { ...process.env, ...env, CALLS: log, PATH: `${directory}${delimiter}${process.env.PATH}` },
    });
    return { status, calls: readFileSync(log, 'utf8') };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('GitHub validation covers both branches and gates production on main pushes', () => {
  assert.deepEqual(Object.keys(triggersOf(ci)).sort(), ['pull_request', 'push', 'workflow_dispatch']);
  for (const event of ['pull_request', 'push']) {
    assert.deepEqual(triggersOf(ci)[event].branches, ['develop', 'main']);
  }
  for (const workflow of [ci, browser, daily]) {
    assert.deepEqual(workflow.permissions, { contents: 'read' });
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (job.uses) continue;
      assert.equal(job.container, undefined, `${name} must run natively without a container`);
      assert.equal(job['runs-on'], 'ubuntu-24.04', `${name} must use the standard Ubuntu runner`);
    }
  }
  assert.equal(ci.env.PLAYWRIGHT_BROWSERS_PATH, undefined);
  assert.equal(browser.env.PLAYWRIGHT_BROWSERS_PATH, undefined);
  const production = ci.jobs.production;
  assert.equal(production.needs, 'validation-gate');
  assert.equal(production.environment, 'production');
  assert.equal(
    production.if,
    "github.repository == 'gymtracksaas/gymsas' && github.event_name == 'push' && github.ref == 'refs/heads/main' && vars.PRODUCTION_ENABLED == 'true' && github.actor != 'dependabot[bot]'",
  );
  const releaseStep = production.steps.find((step) => step.name === 'Apply SQL, stage, smoke, promote and publish');
  assert.match(releaseStep?.run ?? '', /release-guards\.mjs assert-secrets/);
});

test('every workflow step uses bash with pipefail', () => {
  for (const workflow of [ci, browser, daily]) {
    assert.equal(workflow.defaults?.run?.shell, 'bash');
    for (const [name, job] of Object.entries(workflow.jobs)) {
      assert.equal(job.defaults?.run?.shell, undefined, `${name} must keep the workflow shell`);
      for (const step of job.steps ?? []) assert.equal(step.shell, undefined, `${name} must keep the workflow shell`);
    }
  }
});

test('a failing database suite fails its CI step', () => {
  const job = ci.jobs['database-validation'];
  assert.deepEqual(job.strategy, { 'fail-fast': false, matrix: { part: ['suites', 'policies'] } });
  const step = job.steps.find(({ run }) => run?.includes('pnpm test:database'));
  assert.equal(step.env.DATABASE_PART, '${{ matrix.part }}');
  assert.match(step.run, /--part=\$DATABASE_PART/);
  for (const status of [0, 1]) {
    assert.equal(runStep(step.run, { commands: { pnpm: `exit ${status}` } }).status, status);
  }
});

test('CI starts the built API after building it', () => {
  const commands = ci.jobs['app-validation'].steps.map(({ run }) => run ?? '');
  const build = commands.findIndex((run) => run.includes('pnpm build:api'));
  const start = commands.findIndex((run) => run.includes('scripts/perf/measure-api-startup.mjs'));
  assert.ok(build >= 0 && start > build);
});

test('browser tests are required for main and stay out of develop validation', () => {
  const forMain = "github.base_ref == 'main' || github.ref == 'refs/heads/main'";
  assert.equal(ci.jobs['browser-tests'].if, forMain);
  assert.equal(ci.jobs['browser-tests'].uses, './.github/workflows/browser-tests.yml');
  assert.equal(ci.jobs['browser-tests'].with.sha, '${{ github.sha }}');
  assert.deepEqual(Object.keys(triggersOf(browser)), ['workflow_call']);
  for (const [name, job] of Object.entries(ci.jobs)) {
    assert.doesNotMatch(JSON.stringify(job.steps ?? []), /playwright|run-journeys/i, `${name} must not run browser tests`);
  }

  const gate = ci.jobs['validation-gate'];
  assert.equal(gate.if, 'always()');
  assert.deepEqual(gate.needs, ['app-validation', 'delivery-validation', 'database-validation', 'browser-tests']);
  const [step] = gate.steps;
  assert.equal(step.env.BROWSER_REQUIRED, `\${{ ${forMain} }}`);
  const passes = (browserRequired, overrides = {}) => {
    const results = Object.fromEntries(gate.needs.map((name) => [name, { result: 'success', outputs: {} }]));
    for (const [name, result] of Object.entries(overrides)) results[name] = { result, outputs: {} };
    return runStep(step.run, {
      env: { NEEDS: JSON.stringify(results), BROWSER_REQUIRED: String(browserRequired) },
    }).status === 0;
  };
  assert.equal(passes(true), true);
  assert.equal(passes(false, { 'browser-tests': 'skipped' }), true);
  assert.equal(passes(true, { 'browser-tests': 'skipped' }), false);
  for (const required of [true, false]) {
    for (const result of ['failure', 'cancelled']) {
      for (const name of gate.needs) assert.equal(passes(required, { [name]: result }), false, `${name} ${result}`);
    }
    for (const name of gate.needs.filter((entry) => entry !== 'browser-tests')) {
      assert.equal(passes(required, { [name]: 'skipped', 'browser-tests': required ? 'success' : 'skipped' }), false, name);
    }
  }
});

test('the daily run tests develop and reports a failure in one issue', () => {
  assert.deepEqual(Object.keys(triggersOf(daily)).sort(), ['schedule', 'workflow_dispatch']);
  assert.equal(triggersOf(daily).schedule.length, 1);
  assert.match(triggersOf(daily).schedule[0].cron, /^\d+ 6 \* \* \*$/);
  assert.equal(daily.jobs['browser-tests'].uses, './.github/workflows/browser-tests.yml');
  assert.equal(daily.jobs['browser-tests'].with.sha, '${{ needs.source.outputs.sha }}');
  const [source] = daily.jobs.source.steps;
  const [own, develop] = ['a'.repeat(40), 'b'.repeat(40)];
  const sourceFor = (ref) => runStep(source.run.replaceAll('$GITHUB_OUTPUT', '$CALLS'), {
    env: { GITHUB_REF: ref, GITHUB_SHA: own, GITHUB_REPOSITORY: 'gymtracksaas/gymsas', DEVELOP: develop },
    commands: { gh: '[[ "$2" == repos/gymtracksaas/gymsas/commits/develop ]] && printf "%s\\n" "$DEVELOP"' },
  }).calls.trim();
  assert.equal(sourceFor('refs/heads/main'), `sha=${develop}`);
  assert.equal(sourceFor('refs/heads/develop'), `sha=${own}`);

  const report = daily.jobs['report-failure'];
  assert.deepEqual(report.needs, ['source', 'browser-tests']);
  assert.deepEqual(report.permissions, { issues: 'write' });
  assert.match(report.if, /!cancelled\(\) && github\.event_name == 'schedule' && needs\.browser-tests\.result != 'success'/);
  const [step] = report.steps;
  const reportWith = (issues) => runStep(step.run, {
    env: { TITLE: step.env.TITLE, SOURCE_SHA: 'a'.repeat(40), RUN_URL: 'https://example.test/run', ISSUES: JSON.stringify(issues) },
    commands: { gh: 'if [[ "$1 $2" == "issue list" ]]; then printf "%s" "$ISSUES"; else printf "%s\\n" "$*" >> "$CALLS"; fi' },
  });
  const created = reportWith([{ number: 4, title: 'Another issue' }]);
  assert.equal(created.status, 0);
  assert.match(created.calls, /^issue create --title Daily browser tests are failing on develop .*a{40}: https:\/\/example\.test\/run/);
  const updated = reportWith([{ number: 9, title: step.env.TITLE }, { number: 7, title: step.env.TITLE }]);
  assert.equal(updated.status, 0);
  assert.match(updated.calls, /^issue comment 7 --body /);
  assert.equal(updated.calls.trim().split('\n').length, 1);
});

test('workflow artifacts are rerun-safe within one workflow run', () => {
  for (const name of ['ci', 'browser-tests', 'daily-browser-tests']) {
    const raw = readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');
    assert.doesNotMatch(raw, /run_attempt|GITHUB_RUN_ATTEMPT/);
  }
  const steps = Object.values(browser.jobs).flatMap((job) => job.steps ?? []);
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
  const receipts = browser.jobs.receipts;
  assert.equal(receipts.needs, 'member-browser-validation');
  assert.equal(receipts.if, undefined);
  const verifyBrowser = receipts.steps.find((step) => step.name === 'Verify every Member browser test passed exactly once');
  assert.match(verifyBrowser?.run ?? '', /\.runId == \$runId/);
  assert.match(verifyBrowser?.run ?? '', /\.sourceSha == \$sha/);
  const verifySmoke = receipts.steps.find((step) => step.name === 'Require all discovered Auth and API smoke cases to pass');
  assert.match(verifySmoke?.run ?? '', /\.runId == \$runId/);
  assert.match(verifySmoke?.run ?? '', /\.sourceSha == \$sha/);
});
