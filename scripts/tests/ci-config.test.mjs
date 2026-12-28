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
const validation = yaml('../../.github/workflows/validation.yml');
const release = yaml('../../.github/workflows/release.yml');
const previousApp = yaml('../../.github/workflows/previous-app.yml');
const browser = yaml('../../.github/workflows/browser-tests.yml');
const daily = yaml('../../.github/workflows/daily-browser-tests.yml');
const releasePull = yaml('../../.github/workflows/release-pr.yml');
const workflows = {
  ci, validation, release, 'previous-app': previousApp, 'browser-tests': browser, 'daily-browser-tests': daily, 'release-pr': releasePull,
};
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

test('CI tool installs disable npm lifecycle scripts', () => {
  const setup = yaml('../../.github/actions/setup/action.yml');
  const pnpm = setup.runs.steps.find(({ name }) => name === 'Install pinned pnpm');
  const vercel = release.jobs.production.steps.find(({ run }) => run?.includes('npm install'));
  assert.match(pnpm.run, /^npm install --global --ignore-scripts pnpm@\d+\.\d+\.\d+$/m);
  assert.match(vercel.run, /^npm install -g --ignore-scripts vercel@\d+\.\d+\.\d+$/m);
});

test('PGDG key download is HTTPS-only and only the pinned primary key reaches sudo', () => {
  const postgres = yaml('../../.github/actions/postgres/action.yml');
  const [{ run }] = postgres.runs.steps;
  assert.match(run, /curl .* --proto '=https' --proto-redir '=https'/);

  const pinned = 'B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8';
  const other = '0000000000000000000000000000000000000000';
  const primary = (fingerprint) => `pub:::::::::\nfpr:::::::::${fingerprint}:\n`;
  for (const [keys, expected] of [
    [primary(pinned), { status: 91, calls: 'sudo\n' }],
    [primary(other), { status: 1, calls: '' }],
    [primary(other) + `sub:::::::::\nfpr:::::::::${pinned}:\n`, { status: 1, calls: '' }],
    [primary(pinned) + primary(other), { status: 1, calls: '' }],
  ]) {
    const result = runStep(`test() { return 1; }\n${run}`, {
      env: { RUNNER_TEMP: tmpdir(), PGDG_KEYS: keys },
      commands: {
        curl: '[[ "${!#}" == "https://www.postgresql.org/media/keys/ACCC4CF8.asc" ]]',
        gpg: 'printf "%s" "$PGDG_KEYS"',
        sudo: 'echo sudo >> "$CALLS"; exit 91',
      },
    });
    assert.deepEqual(result, expected);
  }
});

test('CodeQL analyzes both languages with security-extended queries and pinned actions', () => {
  const codeql = yaml('../../.github/workflows/codeql.yml');
  const triggers = triggersOf(codeql);
  assert.deepEqual(triggers.push.branches, ['main', 'develop']);
  assert.deepEqual(triggers.pull_request.branches, ['main', 'develop']);
  assert.equal(triggers.schedule.length, 1);
  assert.deepEqual(codeql.permissions, { 'security-events': 'write', actions: 'read', contents: 'read' });
  const analyze = codeql.jobs.analyze;
  assert.equal(analyze['runs-on'], 'ubuntu-24.04');
  assert.deepEqual(analyze.strategy, { 'fail-fast': false, matrix: { language: ['javascript-typescript', 'actions'] } });
  for (const step of analyze.steps) assert.match(step.uses, /@[0-9a-f]{40}$/);
  const checkout = analyze.steps.find(({ uses }) => uses?.startsWith('actions/checkout@'));
  assert.equal(checkout.with['persist-credentials'], false);
  const init = analyze.steps.find(({ uses }) => uses?.startsWith('github/codeql-action/init@'));
  assert.equal(init.with.languages, '${{ matrix.language }}');
  assert.equal(init.with.queries, 'security-extended');
  const upload = analyze.steps.find(({ uses }) => uses?.startsWith('github/codeql-action/analyze@'));
  assert.equal(upload.with.category, '/language:${{ matrix.language }}');
});

test('develop and main have separate workflows on standard runners', () => {
  assert.deepEqual(Object.keys(triggersOf(ci)).sort(), ['pull_request', 'push', 'workflow_dispatch']);
  assert.deepEqual(Object.keys(triggersOf(release)).sort(), ['pull_request', 'push']);
  for (const event of ['pull_request', 'push']) {
    assert.deepEqual(triggersOf(ci)[event].branches, ['develop']);
    assert.deepEqual(triggersOf(release)[event].branches, ['main']);
  }
  for (const [file, workflow] of Object.entries(workflows)) {
    assert.deepEqual(workflow.permissions, { contents: 'read' }, file);
    assert.equal(workflow.env?.PLAYWRIGHT_BROWSERS_PATH, undefined);
    for (const [name, job] of Object.entries(workflow.jobs)) {
      if (job.uses) continue;
      assert.equal(job.container, undefined, `${name} must run natively without a container`);
      assert.equal(job['runs-on'], 'ubuntu-24.04', `${name} must use the standard Ubuntu runner`);
    }
  }
});

test('every workflow step uses bash with pipefail', () => {
  for (const workflow of Object.values(workflows)) {
    assert.equal(workflow.defaults?.run?.shell, 'bash');
    for (const [name, job] of Object.entries(workflow.jobs)) {
      assert.equal(job.defaults?.run?.shell, undefined, `${name} must keep the workflow shell`);
      for (const step of job.steps ?? []) assert.equal(step.shell, undefined, `${name} must keep the workflow shell`);
    }
  }
});

test('a failing database suite fails its CI step', () => {
  const job = validation.jobs['database-validation'];
  assert.deepEqual(job.strategy, { 'fail-fast': false, matrix: { part: ['suites', 'policies'] } });
  const step = job.steps.find(({ run }) => run?.includes('pnpm test:database'));
  assert.equal(step.env.DATABASE_PART, '${{ matrix.part }}');
  assert.match(step.run, /--part=\$DATABASE_PART/);
  for (const status of [0, 1]) {
    assert.equal(runStep(step.run, { commands: { pnpm: `exit ${status}` } }).status, status);
  }
});

test('a failed database suite still shares regenerated catalogs and stays failed', () => {
  const { steps } = validation.jobs['database-validation'];
  const regenerate = steps.find(({ name }) => name === 'Regenerate unpublished catalogs after a failed check');
  assert.equal(regenerate.if, "failure() && matrix.part == 'suites'");
  const upload = steps.find(({ uses }) => uses?.startsWith('actions/upload-artifact@'));
  assert.equal(upload.with.name, 'regenerated-catalogs-${{ github.run_id }}');
  assert.equal(upload.with.overwrite, true);
  for (const step of steps) assert.equal(step['continue-on-error'], undefined);
});

test('CI starts the built API after building it', () => {
  const commands = validation.jobs['app-validation'].steps.map(({ run }) => run ?? '');
  const build = commands.findIndex((run) => run.includes('pnpm build:api'));
  const start = commands.findIndex((run) => run.includes('scripts/perf/measure-api-startup.mjs'));
  assert.ok(build >= 0 && start > build);
});

function gatePasses(gate, results) {
  const [step] = gate.steps;
  const needs = Object.fromEntries(Object.entries(results).map(([name, result]) => [name, { result, outputs: {} }]));
  return runStep(step.run, { env: { NEEDS: JSON.stringify(needs), REQUIRED: step.env.REQUIRED } }).status === 0;
}

test('each gate needs every job of its workflow and accepts success only', () => {
  const gates = [
    [ci.jobs['validation-gate'], ['validation']],
    [release.jobs['release-gate'], ['candidate', 'validation', 'browser-tests', 'previous-app']],
  ];
  for (const [gate, jobs] of gates) {
    assert.equal(gate.if, 'always()');
    assert.deepEqual(gate.needs, jobs);
    assert.equal(gate.steps[0].env.REQUIRED, jobs.join(' '));
    const passed = Object.fromEntries(jobs.map((name) => [name, 'success']));
    assert.equal(gatePasses(gate, passed), true);
    for (const name of jobs) {
      for (const result of ['failure', 'cancelled', 'skipped']) {
        assert.equal(gatePasses(gate, { ...passed, [name]: result }), false, `${name} ${result}`);
      }
      assert.equal(gatePasses(gate, Object.fromEntries(jobs.filter((job) => job !== name).map((job) => [job, 'success']))), false, name);
    }
  }
});

test('a develop run can never report the check that main requires', () => {
  for (const [file, workflow] of Object.entries(workflows)) {
    if (workflow === release) continue;
    assert.ok(!Object.hasOwn(workflow.jobs, 'release-gate'), `${file} must not report release-gate`);
  }
  const alias = release.jobs['validation-gate'];
  assert.equal(alias.if, 'always()');
  assert.equal(alias.needs, 'release-gate');
  assert.equal(alias.steps[0].env.RELEASE_GATE, '${{ needs.release-gate.result }}');
  for (const [result, status] of [['success', 0], ['failure', 1], ['skipped', 1], ['cancelled', 1]]) {
    assert.equal(runStep(alias.steps[0].run, { env: { RELEASE_GATE: result } }).status, status, result);
  }
});

test('browser tests are required for main and stay out of develop validation', () => {
  assert.equal(release.jobs['browser-tests'].uses, './.github/workflows/browser-tests.yml');
  assert.equal(release.jobs['browser-tests'].with.sha, '${{ github.sha }}');
  for (const name of ['validation', 'browser-tests', 'previous-app']) assert.equal(release.jobs[name].if, undefined, name);
  for (const workflow of [ci, release]) assert.equal(workflow.jobs.validation.uses, './.github/workflows/validation.yml');
  assert.deepEqual(Object.keys(ci.jobs), ['validation', 'validation-gate']);
  for (const workflow of [validation, browser, previousApp]) assert.deepEqual(Object.keys(triggersOf(workflow)), ['workflow_call']);
  assert.doesNotMatch(JSON.stringify(validation.jobs), /playwright|run-journeys/i);
});

test('the previous app runs its own journeys with only the candidate migrations changed', () => {
  assert.deepEqual(release.jobs['previous-app'].with, {
    previous: '${{ needs.candidate.outputs.previous }}', candidate: '${{ github.sha }}',
  });
  const { steps, strategy } = previousApp.jobs.journeys;
  assert.equal(steps[0].with.ref, '${{ inputs.previous }}');
  const install = steps.find(({ name }) => name === 'Install the candidate migrations under the previous app').run;
  assert.match(install, /^git checkout "\$CANDIDATE" -- supabase\/migrations \.github\/actions\/postgres$/m);
  const journeys = steps.at(-1).run;
  assert.match(journeys, new RegExp(`--shard=\\$SHARD/${strategy.matrix.shard.length}"`));
  assert.doesNotMatch(journeys, /--grep-invert|\|\| true/);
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
  assert.match(report.if, /!cancelled\(\) && \(github\.event_name == 'schedule' \|\| inputs\.daily\) && needs\.browser-tests\.result != 'success'/);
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

test('the release pull request opens only after passing daily tests or by hand, and cannot merge or start production', () => {
  const prepare = daily.jobs['prepare-release'];
  assert.equal(prepare.needs, 'browser-tests');
  assert.equal(prepare.if, "${{ github.event_name == 'schedule' || inputs.daily }}");
  assert.deepEqual(prepare.with, { create: true });
  assert.deepEqual(triggersOf(releasePull).push, { branches: ['develop'] });
  const job = releasePull.jobs['pull-request'];
  assert.deepEqual(job.permissions, { contents: 'read', 'pull-requests': 'write' });
  assert.equal(job.environment, undefined);
  assert.doesNotMatch(JSON.stringify(releasePull), /secrets\./);
  assert.equal(job.steps.at(-1).env.CREATE, "${{ inputs.create || github.event_name == 'workflow_dispatch' }}");
});

test('workflow artifacts are rerun-safe within one workflow run', () => {
  for (const name of Object.keys(workflows)) {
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
