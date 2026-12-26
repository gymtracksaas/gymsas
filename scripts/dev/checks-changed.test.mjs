import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { assertVitestSelection, browserJourneys, changedPaths, commandDecisions, explicitPath, makePlan, runCommand, testKind } from './checks-changed.mjs';
import { resolveCommit } from './local-git.mjs';
import { pnpmPath } from '../qa/pnpm-path.mjs';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'gymtrack focused checks '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const put = (file, text = 'fixture') => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  git('init', '--quiet');
  put('README.md');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'base');
  return { root, git, put, base: git('rev-parse', 'HEAD') };
}

test('Git-based checks accept symbolic revisions without executable PATH lookup', t => {
  const f = fixture(t);
  f.put('scripts/example.test.mjs', 'test("example", () => {});\n');
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'test');

  for (const file of ['dev/checks-changed.mjs', 'dev/local-git.mjs', 'qa/pnpm-path.mjs', 'db/bash-path.mjs', 'test-delta.cjs']) {
    f.put(`scripts/${file}`, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  }
  const run = (script, ...args) => spawnSync(process.execPath, [join(f.root, 'scripts', script), ...args], {
    cwd: f.root,
    encoding: 'utf8',
    env: { ...process.env, PATH: '' },
  });

  const checks = run('dev/checks-changed.mjs', '--plan', '--json', '--base', 'HEAD~1');
  assert.equal(checks.status, 0, checks.stderr);
  assert.equal(JSON.parse(checks.stdout).mergeBase, f.base);

  const delta = run('test-delta.cjs', '--json', '--base', 'HEAD~1', '--head', 'HEAD');
  assert.equal(delta.status, 0, delta.stderr);
  const result = JSON.parse(delta.stdout);
  assert.equal(result.range, 'HEAD~1...HEAD');

  for (const [script, ...args] of [
    ['dev/checks-changed.mjs', '--plan', '--base=--help'],
    ['test-delta.cjs', '--base', 'HEAD', '--head=--help'],
  ]) {
    const invalid = run(script, ...args);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /revision/);
  }
});

test('Git revision resolution accepts commit refs and rejects malformed or non-commit input', t => {
  const f = fixture(t);
  f.git('branch', 'baseline');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'tag', '-am', 'baseline', 'baseline-tag');
  for (const revision of [f.base, 'refs/heads/baseline', 'refs/tags/baseline-tag']) {
    assert.equal(resolveCommit(f.root, revision), f.base);
  }
  for (const revision of ['HEAD\nHEAD', 'HEAD\r', 'HEAD\0', 'HEAD\t', 'HEAD^{tree}', 'refs/heads/missing']) {
    assert.throws(() => resolveCommit(f.root, revision), /Git revision/);
  }
});

const options = base => ({ base, test: [] });

test('real Playwright CLI keeps grouped file filters separate from variadic project names', t => {
  const f = fixture(t);
  const require = createRequire(import.meta.url);
  const files = ['tests/e2e/member-permissions/owner-journey.spec.ts', 'tests/e2e/member-permissions/plan-lifecycle.spec.ts'];
  const testModule = require.resolve('@playwright/test');
  for (const file of [...files, 'tests/e2e/member-permissions/unselected.spec.ts']) {
    f.put(file, `import { test } from ${JSON.stringify(testModule)}; test('selected case', () => {});\n`);
  }
  f.put('playwright.config.mjs', "export default { testDir: './tests/e2e', projects: [{ name: 'focused' }] };\n");
  for (const name of [undefined, 'selected case']) {
    const job = makePlan(f.root, { ...options(f.base), test: files, project: 'focused', name }).jobs[0];
    const args = job.args.slice(1);
    while (args.includes('--selected-file')) args.splice(args.indexOf('--selected-file'), 2);
    const output = execFileSync(process.execPath, [require.resolve('@playwright/test/cli'), 'test', '--list', '--config', join(f.root, 'playwright.config.mjs'), ...args], { cwd: f.root, encoding: 'utf8', timeout: 15000 });
    assert.match(output, /Total: 2 tests in 2 files/);
    assert.doesNotMatch(output, /unselected\.spec/);
    for (const file of files) assert.ok(output.includes(file.split('/').at(-1)));
  }
});

test('Git collection includes branch commits, index, working tree, untracked files and deletions', t => {
  const f = fixture(t);
  f.put('scripts/dev/committed.test.mjs');
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'test');
  f.put('scripts/dev/staged.test.mjs');
  f.git('add', '.');
  f.put('README.md', 'dirty');
  f.put('scripts/dev/untracked space.test.mjs');
  f.git('rm', '--quiet', 'scripts/dev/committed.test.mjs');
  assert.deepEqual(changedPaths(f.root, f.base).paths, ['README.md', 'scripts/dev/committed.test.mjs', 'scripts/dev/staged.test.mjs', 'scripts/dev/untracked space.test.mjs']);
  const plan = makePlan(f.root, options(f.base));
  assert.deepEqual(plan.files, ['scripts/dev/staged.test.mjs', 'scripts/dev/untracked space.test.mjs']);
  assert.match(plan.warnings.join(' '), /Deleted test/);
});

test('renamed tests run the destination only, while missing baselines fail', t => {
  const f = fixture(t);
  f.put('scripts/dev/old.test.mjs');
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'test');
  const base = f.git('rev-parse', 'HEAD');
  f.git('mv', 'scripts/dev/old.test.mjs', 'scripts/dev/new.test.mjs');
  assert.deepEqual(makePlan(f.root, options(base)).files, ['scripts/dev/new.test.mjs']);
  assert.throws(() => changedPaths(f.root, 'refs/heads/missing'));
});

test('staged changes remain visible when unstaged edits restore HEAD contents', t => {
  const f = fixture(t);
  const file = 'scripts/dev/staged.test.mjs';
  f.put(file, 'original');
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'test');
  const base = f.git('rev-parse', 'HEAD');
  f.put(file, 'staged regression');
  f.git('add', file);
  f.put(file, 'original');
  assert.deepEqual(changedPaths(f.root, base).paths, [file]);
  assert.deepEqual(makePlan(f.root, options(base)).files, [file]);
});

test('real Vitest execution selects literal files without substring or glob collisions', async t => {
  const f = fixture(t);
  f.put('vitest.config.mjs', "export default { test: { globals: true, include: ['**/*.spec.ts'] } };\n");
  const selected = ['src/selected.spec.ts', 'src/literal [case].spec.ts'];
  for (const file of selected) f.put(file, "it('selected regression', () => {});\n");
  for (const file of ['nested/src/selected.spec.ts', 'src/literal c.spec.ts']) f.put(file, "throw new Error('unselected file executed');\n");
  const report = join(f.root, 'result.json');
  const code = await runCommand(process.execPath, [resolve('scripts/dev/run-vitest-files.mjs'), 'run', '--config', 'vitest.config.mjs', '--no-file-parallelism', ...selected, '-t', 'selected regression', '--reporter=json', `--outputFile=${report}`], { cwd: f.root, timeout: 30000 });
  assert.equal(code, 0);
  const result = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(result.numPassedTests, 2);
  assert.deepEqual(result.testResults.map(test => test.name).sort(), selected.map(file => resolve(f.root, file)).sort());
  assertVitestSelection(result, selected, f.root);
});

test('source-only and documentation changes do not expand into local suites', t => {
  const f = fixture(t);
  f.put('apps/api/src/service.ts');
  f.put('docs/customer-domain-api-contract.yaml');
  const plan = makePlan(f.root, options(f.base));
  assert.deepEqual(plan.jobs, []);
  assert.match(plan.warnings.join(' '), /No runnable tests selected/);
  assert.match(plan.warnings.join(' '), /Non-test inputs/);
});

test('all existing runners receive explicit files and optional case filters', t => {
  const f = fixture(t);
  const files = ['scripts/dev/new.test.mjs', 'apps/web/src/lib/new.test.mjs', 'apps/api/src/auth/new.spec.ts', 'apps/api/test/new.e2e-spec.ts', 'apps/api/test/new.integration.test.ts', 'tests/e2e/member-permissions/owner-journey.spec.ts'];
  for (const file of files) f.put(file);
  const plan = makePlan(f.root, { ...options(f.base), name: '^new case$', project: 'chromium-member-permissions', 'reuse-build': true, 'ephemeral-ports': true, 'parallel-builds': true });
  assert.equal(plan.jobs.length, files.length);
  assert.deepEqual(new Set(plan.jobs.map(job => job.kind)), new Set(['node', 'web', 'api', 'http', 'database', 'playwright']));
  for (const job of plan.jobs) assert.ok(job.args.includes('^new case$'));
  assert.ok(plan.jobs.find(job => job.kind === 'web').args.includes('./apps/web/test-support/server-only-hook.mjs'));
  assert.ok(plan.jobs.find(job => job.kind === 'http').args.includes('vitest.config.e2e.ts'));
  const browserArgs = plan.jobs.find(job => job.kind === 'playwright').args;
  for (const flag of ['--reuse-build', '--ephemeral-ports', '--parallel-builds']) assert.ok(browserArgs.includes(flag));
  const browserFilter = new RegExp(browserArgs.find(arg => arg.endsWith('$') && arg.includes('owner-journey')));
  assert.ok(browserFilter.test('C:\\repo\\tests\\e2e\\member-permissions\\owner-journey.spec.ts'));
  assert.ok(browserFilter.test('/repo/tests/e2e/member-permissions/owner-journey.spec.ts'));
  assert.equal(browserFilter.test('/repo/tests/e2e/member-permissions/owner-journeyXspec.ts'), false);
  assert.equal(plan.automaticInstall, false);
});

test('CLI rejects an invalid --name regex before planning', () => {
  const script = fileURLToPath(new URL('./checks-changed.mjs', import.meta.url));
  const result = spawnSync(process.execPath, [script, '--plan', '--name', '['], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^Invalid --name regex:/);
});

test('database security and templated database tests get separate jobs', t => {
  const f = fixture(t);
  const security = 'apps/api/test/database-security.integration.test.ts';
  const templated = ['apps/api/test/cash.integration.test.ts', 'apps/api/test/members.integration.test.ts'];
  for (const file of [security, ...templated]) f.put(file);
  const plan = makePlan(f.root, options(f.base));
  assert.deepEqual(plan.jobs.map(job => [job.kind, job.files]), [
    ['database', templated],
    ['database', [security]],
  ]);
});

test('explicit files replace discovery, preserve spaces/metacharacters and reject escapes', t => {
  const f = fixture(t);
  f.put('scripts/dev/other.test.mjs');
  const file = 'scripts/dev/a [literal] & b.test.mjs';
  f.put(file);
  const plan = makePlan(f.root, { ...options(f.base), test: [file, file] });
  assert.deepEqual(plan.files, [file]);
  assert.equal(plan.jobs[0].args.at(-1), 'scripts/dev/a [[]literal[]] & b.test.mjs');
  assert.equal(explicitPath(f.root, resolve(f.root, file)), file);
  assert.throws(() => explicitPath(f.root, '../outside.test.mjs'), /inside/);
  assert.throws(() => makePlan(f.root, { ...options(f.base), test: ['README.md'] }), /Unsupported/);
  assert.throws(() => explicitPath(f.root, 'scripts/missing.test.mjs'), /missing/);
});

test('fixtures and Playwright support files cannot accidentally become test entries', () => {
  for (const path of ['tests/e2e/member-permissions/journey-fixtures.ts', 'apps/api/vitest.config.ts', 'apps/api/test/support/helper.ts', 'docs/sample.sql']) assert.equal(testKind(path), null);
});

test('real Node test execution preserves arguments and propagates assertion failure', async t => {
  const f = fixture(t);
  const file = 'scripts/dev/a [literal] & b.test.mjs';
  f.put(file, "import test from 'node:test'; import assert from 'node:assert/strict'; test('added case', () => assert.equal(1, 2));");
  const job = makePlan(f.root, { ...options(f.base), test: [file] }).jobs[0];
  assert.equal(await runCommand(process.execPath, job.args, { cwd: f.root, timeout: 10000 }), 1);
  f.put(file, "import test from 'node:test'; import {writeFileSync} from 'node:fs'; test('added case', () => writeFileSync('ran', 'yes'));");
  assert.equal(await runCommand(process.execPath, job.args, { cwd: f.root, timeout: 10000 }), 0);
  assert.equal(readFileSync(join(f.root, 'ran'), 'utf8'), 'yes');
  const filtered = makePlan(f.root, { ...options(f.base), test: [file], name: 'does not exist' }).jobs[0];
  assert.equal(await runCommand(process.execPath, filtered.args, { cwd: f.root, timeout: 10000 }), 1);
});

test('executor returns nonzero exits, spawn errors and bounded timeouts', async () => {
  assert.equal(await runCommand(process.execPath, ['-e', 'process.exit(7)']), 7);
  await assert.rejects(runCommand('gymtrack-nonexistent-command', []), /ENOENT/);
  assert.equal(await runCommand(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { timeout: 100 }), 124);
});

test('timeout terminates an owned descendant on Linux', { skip: process.platform === 'win32' }, async t => {
  const f = fixture(t);
  const marker = join(f.root, 'pid');
  const source = `const {spawn}=require('node:child_process'); const {writeFileSync}=require('node:fs'); const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'}); writeFileSync(process.argv[1],String(child.pid)); setInterval(()=>{},1000);`;
  assert.equal(await runCommand(process.execPath, ['-e', source, marker], { timeout: 500 }), 124);
  assert.ok(existsSync(marker));
  const pid = Number(readFileSync(marker, 'utf8'));
  const proc = `/proc/${pid}/stat`;
  const running = () => {
    try {
      return !/\) Z /.test(readFileSync(proc, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ESRCH') return false;
      throw error;
    }
  };
  const deadline = Date.now() + 2000;
  // quarantine: #109 existing real-time sleep in test
  while (running() && Date.now() < deadline) await new Promise(done => setTimeout(done, 20));
  assert.equal(running(), false);
});

test('dependency preflight blocks missing dependencies even inside a pnpm script', async t => {
  const f = fixture(t);
  for (const file of ['dev/checks-changed.mjs', 'dev/local-git.mjs', 'qa/pnpm-path.mjs', 'db/bash-path.mjs']) {
    f.put(`scripts/${file}`, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  }
  f.put('package.json', JSON.stringify({ name: 'focused-preflight-fixture', private: true }, null, 2));
  f.put('pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n');
  f.put('apps/api/package.json', JSON.stringify({ name: 'api', private: true }, null, 2));
  f.put('apps/api/src/missing.spec.ts', "throw new Error('Selected test must not execute');\n");
  f.put('.gitignore', 'node_modules\n');
  execFileSync(process.execPath, [pnpmPath(), 'install', '--lockfile-only'], { cwd: f.root, encoding: 'utf8', timeout: 60000 });
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'base');
  const base = f.git('rev-parse', 'HEAD');
  const log = join(f.root, 'runner.log');
  const code = await runCommand(process.execPath, [join(f.root, 'scripts/dev/checks-changed.mjs'), '--base', base, '--test', 'apps/api/src/missing.spec.ts', '--timeout-ms', '15000'], { cwd: f.root, timeout: 20000, env: { ...process.env, pnpm_config_verify_deps_before_run: 'false' }, log });
  assert.notEqual(code, 0);
  assert.match(readFileSync(log, 'utf8'), /Dependency preflight failed/);
  assert.doesNotMatch(readFileSync(log, 'utf8'), /Selected test must not execute|Starting api/);
  assert.equal(existsSync(join(f.root, 'node_modules')), false);
});

test('compatible files share a sequential runner while separate configs stay separate', t => {
  const f = fixture(t);
  const files = ['scripts/dev/a.test.mjs', 'scripts/dev/b.test.mjs', 'apps/api/src/a.spec.ts', 'apps/api/src/b.spec.ts', 'apps/api/test/a.e2e-spec.ts', 'tests/e2e/a.spec.ts', 'tests/e2e/b.spec.ts'];
  for (const file of files) f.put(file);
  const plan = makePlan(f.root, { ...options(f.base), name: '^new$' });
  assert.equal(plan.jobs.length, 4);
  const browser = plan.jobs.find(job => job.kind === 'playwright');
  assert.equal(browser.files.length, 2);
  assert.equal(browser.args.filter(arg => arg === 'scripts/qa/run-journeys.mjs').length, 1);
  assert.equal(browser.args.includes('--reuse-build'), false);
  assert.equal(browser.args.includes('--rebuild'), false);
  assert.ok(plan.jobs.find(job => job.kind === 'api').args.includes('--no-file-parallelism'));
  assert.ok(plan.jobs.find(job => job.kind === 'node').args.includes('--test-concurrency=1'));
});

test('decisions skip docs application work, retain code lint/types and review unknown inputs', t => {
  const f = fixture(t);
  f.put('docs/notes.md');
  let plan = makePlan(f.root, options(f.base));
  assert.ok(plan.decisions.every(item => item.status === 'SKIP'));
  f.put('apps/api/src/service.ts');
  plan = makePlan(f.root, options(f.base));
  assert.equal(plan.decisions.find(item => item.scope === 'api lint/types').status, 'SEPARATE');
  const withLint = makePlan(f.root, { ...options(f.base), 'with-lint': true });
  assert.equal(withLint.decisions.find(item => item.scope === 'api lint/types').status, 'RUN');
  assert.equal(plan.decisions.find(item => item.scope === 'web lint/types').status, 'SKIP');
  assert.equal(plan.decisions.find(item => item.scope === 'tests').status, 'REVIEW');
  f.put('unknown-input.xyz');
  assert.equal(makePlan(f.root, options(f.base)).decisions.find(item => item.scope === 'web lint/types').status, 'REVIEW');
  f.put('package.json', '{}');
  const dependencies = makePlan(f.root, options(f.base)).decisions.find(item => item.scope === 'dependencies');
  assert.equal(dependencies.status, 'RUN');
  assert.deepEqual(dependencies.commands, ['pnpm install --frozen-lockfile --lockfile-only']);
  assert.match(dependencies.reason, /lockfile\/manifest consistency/);
  f.put('tsconfig.json', '{}');
  assert.equal(makePlan(f.root, options(f.base)).decisions.find(item => item.scope === 'dependencies').status, 'RUN');
  rmSync(join(f.root, 'package.json'));
  assert.equal(makePlan(f.root, options(f.base)).decisions.find(item => item.scope === 'dependencies').status, 'REVIEW');
  f.put('apps/api/src/auth/access.ts');
  assert.equal(makePlan(f.root, options(f.base)).decisions.find(item => item.scope === 'security/database acceptance').status, 'REVIEW');
});

test('grouped Node selection cannot hide an unmatched or empty second file', async t => {
  const f = fixture(t);
  const files = ['scripts/dev/a.test.mjs', 'scripts/dev/b.test.mjs'];
  f.put(files[0], "import test from 'node:test'; test('wanted', () => {});");
  f.put(files[1], "import test from 'node:test'; test('other', () => {});");
  const job = makePlan(f.root, { ...options(f.base), name: '^wanted$' }).jobs[0];
  const selectedFiles = files.map(file => resolve(f.root, file));
  assert.equal(await runCommand(process.execPath, job.args, { cwd: f.root, selectedFiles, timeout: 10000 }), 1);
  f.put(files[1], "import test from 'node:test'; test('wanted', () => {});");
  assert.equal(await runCommand(process.execPath, job.args, { cwd: f.root, selectedFiles, timeout: 10000 }), 0);
  f.put(files[1], '');
  assert.equal(await runCommand(process.execPath, job.args, { cwd: f.root, selectedFiles, timeout: 10000 }), 1);
});

test('Vitest evidence requires a passing case in every selected file', () => {
  const cwd = resolve('fixture');
  const files = ['a.spec.ts', 'b.spec.ts'];
  const report = { testResults: [{ name: resolve(cwd, files[0]), assertionResults: [{ status: 'passed' }] }, { name: resolve(cwd, files[1]), assertionResults: [{ status: 'pending' }] }] };
  assert.throws(() => assertVitestSelection(report, files, cwd), /b.spec/);
  report.testResults[1].assertionResults[0].status = 'passed';
  assert.doesNotThrow(() => assertVitestSelection(report, files, cwd));
  report.testResults.push({ name: resolve(cwd, 'unexpected.spec.ts'), assertionResults: [{ status: 'passed' }] });
  assert.throws(() => assertVitestSelection(report, files, cwd), /Unrequested test files/);
  report.testResults.pop();
  report.testResults.pop();
  assert.throws(() => assertVitestSelection(report, files, cwd), /b.spec/);
});

test('coupled manifest, CI config and theme changes auto-select their guard tests unless --test overrides', t => {
  const f = fixture(t);
  f.put('scripts/delivery/policy-installation.test.mjs', "import test from 'node:test'; test('p', () => {});");
  f.put('scripts/tests/ci-config.test.mjs', "import test from 'node:test'; test('c', () => {});");
  f.put('tests/e2e/member-permissions/theme.spec.ts', "test('t', () => {});");
  f.put('scripts/dev/only-me.test.mjs', "import test from 'node:test'; test('o', () => {});");
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'guards');
  const base = f.git('rev-parse', 'HEAD');
  f.put('pnpm-lock.yaml', 'lockfileVersion: 9\n');
  f.put('.github/workflows/browser-tests.yml', 'version: 2.1\n');
  f.put('apps/web/src/app/globals.css', ':root {}\n');
  const autoPlan = makePlan(f.root, options(base));
  assert.deepEqual(autoPlan.files, [
    'scripts/delivery/policy-installation.test.mjs',
    'scripts/tests/ci-config.test.mjs',
    'tests/e2e/member-permissions/theme.spec.ts',
  ]);
  const explicitPlan = makePlan(f.root, { ...options(base), test: ['scripts/dev/only-me.test.mjs'] });
  assert.deepEqual(explicitPlan.files, ['scripts/dev/only-me.test.mjs']);
});

test('workspace manifests select installation policy and --plan leaves the tree untouched', t => {
  const f = fixture(t);
  for (const file of ['dev/checks-changed.mjs', 'dev/local-git.mjs', 'qa/pnpm-path.mjs', 'db/bash-path.mjs']) f.put(`scripts/${file}`, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  f.put('scripts/delivery/policy-installation.test.mjs', "import test from 'node:test'; test('policy', () => {});");
  f.put('package.json', JSON.stringify({ name: 'manifest-fixture', private: true }));
  f.put('pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n');
  f.put('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  f.put('apps/web/package.json', JSON.stringify({ name: 'web', private: true }));
  f.put('apps/api/package.json', JSON.stringify({ name: 'api', private: true }));
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'manifests');
  const base = f.git('rev-parse', 'HEAD');
  for (const file of ['package.json', 'apps/web/package.json', 'apps/api/package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) f.put(file, `${readFileSync(join(f.root, file), 'utf8')}\n`);
  const before = f.git('status', '--porcelain');
  const output = execFileSync(process.execPath, [join(f.root, 'scripts/dev/checks-changed.mjs'), '--plan', '--json', '--base', base], { cwd: f.root, encoding: 'utf8' });
  const plan = JSON.parse(output);
  const dependencies = plan.decisions.find(item => item.scope === 'dependencies');
  assert.equal(dependencies.status, 'RUN');
  assert.deepEqual(dependencies.commands, ['pnpm install --frozen-lockfile --lockfile-only']);
  assert.match(dependencies.reason, /lockfile\/manifest consistency/);
  assert.deepEqual(plan.files, ['scripts/delivery/policy-installation.test.mjs']);
  assert.equal(plan.planOnly, true);
  assert.equal(plan.automaticInstall, false);
  assert.equal(f.git('status', '--porcelain'), before);
});

test('each root and workspace manifest flags lockfile verification and installation policy', t => {
  for (const file of ['package.json', 'apps/web/package.json', 'apps/api/package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    const f = fixture(t);
    f.put('scripts/delivery/policy-installation.test.mjs', "import test from 'node:test'; test('policy', () => {});");
    f.put(file, 'initial\n');
    f.git('add', '.');
    f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'manifest');
    const base = f.git('rev-parse', 'HEAD');
    f.put(file, 'changed\n');
    const plan = makePlan(f.root, options(base));
    const dependencies = plan.decisions.find(item => item.scope === 'dependencies');
    assert.equal(dependencies.status, 'RUN', file);
    assert.deepEqual(dependencies.commands, ['pnpm install --frozen-lockfile --lockfile-only'], file);
    assert.deepEqual(plan.files, ['scripts/delivery/policy-installation.test.mjs'], file);
  }
});

let fixtureLockfile;
function writeFixtureLockfile(f) {
  if (fixtureLockfile === undefined) {
    execFileSync(process.execPath, [pnpmPath(), 'install', '--lockfile-only'], { cwd: f.root, encoding: 'utf8', timeout: 60000 });
    fixtureLockfile = readFileSync(join(f.root, 'pnpm-lock.yaml'), 'utf8');
  } else {
    f.put('pnpm-lock.yaml', fixtureLockfile);
  }
}

test('manifest mismatch blocks selected tests during execution preflight', async t => {
  const f = fixture(t);
  for (const file of ['dev/checks-changed.mjs', 'dev/local-git.mjs', 'qa/pnpm-path.mjs', 'db/bash-path.mjs']) f.put(`scripts/${file}`, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  f.put('scripts/delivery/policy-installation.test.mjs', "import test from 'node:test'; import {writeFileSync} from 'node:fs'; test('policy', () => writeFileSync('policy-ran', 'yes'));");
  f.put('package.json', JSON.stringify({ name: 'preflight-fixture', private: true }, null, 2));
  f.put('pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n');
  f.put('apps/web/package.json', JSON.stringify({ name: 'web', private: true }, null, 2));
  f.put('apps/api/package.json', JSON.stringify({ name: 'api', private: true }, null, 2));
  f.put('.gitignore', 'node_modules\n.cache\npolicy-ran\n');
  writeFixtureLockfile(f);
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'manifests');
  const base = f.git('rev-parse', 'HEAD');
  f.put('apps/web/package.json', JSON.stringify({ name: 'web', private: true, dependencies: { 'left-pad': '1.3.0' } }, null, 2));
  const log = join(f.root, 'runner.log');
  const code = await runCommand(process.execPath, [join(f.root, 'scripts/dev/checks-changed.mjs'), '--base', base, '--timeout-ms', '60000'], { cwd: f.root, timeout: 90000, log });
  assert.notEqual(code, 0);
  assert.match(readFileSync(log, 'utf8'), /Manifest\/lockfile preflight failed/);
  assert.equal(existsSync(join(f.root, 'policy-ran')), false);
  assert.doesNotThrow(() => f.git('diff', '--quiet', '--', 'pnpm-lock.yaml'));
});

test('a single delivery script selects only its affected test while shared manifests select installation policy', t => {
  const f = fixture(t);
  for (const file of ['scripts/delivery/guards.test.mjs', 'scripts/delivery/policy-installation.test.mjs', 'scripts/delivery/evidence-collection-integration.test.mjs', 'scripts/tests/ci-config.test.mjs']) f.put(file, "import test from 'node:test'; test('mapped', () => {});");
  f.put('scripts/delivery/guards.mjs', 'export const guards = true;\n');
  f.put('pnpm-lock.yaml', "lockfileVersion: '9.0'\n");
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'mapped');
  const base = f.git('rev-parse', 'HEAD');
  f.put('scripts/delivery/guards.mjs', 'export const guards = false;\n');
  assert.deepEqual(makePlan(f.root, options(base)).files, ['scripts/delivery/guards.test.mjs']);
  f.git('checkout', '--', 'scripts/delivery/guards.mjs');
  f.put('pnpm-lock.yaml', "lockfileVersion: '9.0'\n# changed\n");
  assert.deepEqual(makePlan(f.root, options(base)).files, ['scripts/delivery/policy-installation.test.mjs']);
  const explicit = makePlan(f.root, { ...options(base), test: ['scripts/delivery/guards.test.mjs'] });
  assert.deepEqual(explicit.files, ['scripts/delivery/guards.test.mjs']);
});

test('known non-colocated scripts map to their companion tests', t => {
  const mappings = [
    ['scripts/qa/build-provenance.mjs', ['scripts/tests/build-provenance.test.mjs']],
    ['scripts/qa/check-journey-rules.mjs', ['scripts/tests/journey-rules.test.mjs']],
    ['scripts/delivery/install-tools.sh', ['scripts/delivery/policy-installation.test.mjs']],
    ['scripts/delivery/privileged-entry.mjs', ['scripts/delivery/policy-installation.test.mjs', 'scripts/delivery/privileged-entry.test.mjs']],
    ['scripts/delivery/evidence-collector.mjs', ['scripts/delivery/evidence-collection-integration.test.mjs', 'scripts/delivery/evidence-collector.test.mjs']],
    ['scripts/ci/install-node.sh', ['scripts/delivery/policy-installation.test.mjs', 'scripts/tests/ci-config.test.mjs']],
    ['scripts/db/manual-dev.mjs', ['scripts/db/manual-dev.test.mjs', 'scripts/db/manual-receipt.test.mjs']],
    ['scripts/db/catalog-version.mjs', ['scripts/db/catalog-guard.test.mjs', 'scripts/db/catalog-selection.test.mjs']],
    ['scripts/ci/validate-customer-openapi.py', ['scripts/ci/openapi-validation.test.mjs']],
    ['docs/payment-periods-api.yaml', ['scripts/ci/openapi-validation.test.mjs']],
  ];
  for (const [script, expected] of mappings) {
    const f = fixture(t);
    for (const file of expected) f.put(file, "import test from 'node:test'; test('mapped', () => {});");
    f.git('add', '.');
    f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'mapped');
    const base = f.git('rev-parse', 'HEAD');
    f.put(script);
    assert.deepEqual(makePlan(f.root, options(base)).files, [...expected].sort(), script);
  }
});

test('state-store, policy manifest and inspect scripts map to all companion test callers', t => {
  const cases = [
    ['scripts/delivery/state-store.mjs', ['scripts/delivery/state-store-cli.test.mjs', 'scripts/delivery/state-store-review-regression.test.mjs', 'scripts/delivery/state-store.test.mjs']],
    ['scripts/delivery/policy-installation.manifest.json', ['scripts/delivery/policy-installation.test.mjs', 'scripts/tests/ci-config.test.mjs']],
    ['scripts/ci/circleci-inspect.mjs', ['scripts/ci/circleci-inspect.test.mjs']],
  ];
  for (const [script, expected] of cases) {
    const f = fixture(t);
    for (const file of expected) f.put(file, "import test from 'node:test'; test('mapped', () => {});");
    f.git('add', '.');
    f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'mapped');
    const base = f.git('rev-parse', 'HEAD');
    f.put(script);
    assert.deepEqual(makePlan(f.root, options(base)).files, [...expected].sort(), script);
  }
  const f = fixture(t);
  f.put('scripts/delivery/guards.test.mjs', "import test from 'node:test'; test('mapped', () => {});");
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'mapped');
  const base = f.git('rev-parse', 'HEAD');
  f.put('scripts/delivery/guards.mjs', 'export const guards = true;\n');
  assert.deepEqual(makePlan(f.root, options(base)).files, ['scripts/delivery/guards.test.mjs']);
});

test('state-store CLI companion mapping selects all three regression suites', t => {
  const f = fixture(t);
  for (const file of ['scripts/delivery/state-store-cli.test.mjs', 'scripts/delivery/state-store-review-regression.test.mjs', 'scripts/delivery/state-store.test.mjs', 'scripts/delivery/policy-installation.test.mjs', 'scripts/delivery/guards.test.mjs']) {
    f.put(file, "import test from 'node:test'; test('mapped', () => {});");
  }
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'mapped');
  const base = f.git('rev-parse', 'HEAD');
  f.put('scripts/delivery/state-store-cli.mjs', 'export const cli = true;\n');
  assert.deepEqual(makePlan(f.root, options(base)).files, ['scripts/delivery/state-store-cli.test.mjs', 'scripts/delivery/state-store-review-regression.test.mjs', 'scripts/delivery/state-store.test.mjs']);
  const selected = makePlan(f.root, options(base)).files;
  assert.ok(!selected.includes('scripts/delivery/policy-installation.test.mjs'));
  assert.ok(!selected.includes('scripts/delivery/guards.test.mjs'));
});

test('frozen lockfile verification fails on a manifest mismatch without mutating tracked files', async t => {
  const f = fixture(t);
  f.put('package.json', JSON.stringify({ name: 'lockfile-fixture', private: true }, null, 2));
  f.put('pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n');
  f.put('apps/web/package.json', JSON.stringify({ name: 'web', private: true }, null, 2));
  f.put('apps/api/package.json', JSON.stringify({ name: 'api', private: true }, null, 2));
  f.put('.gitignore', 'node_modules\n');
  writeFixtureLockfile(f);
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'lockfile');
  const lockfile = readFileSync(join(f.root, 'pnpm-lock.yaml'), 'utf8');
  f.put('apps/web/package.json', JSON.stringify({ name: 'web', private: true, dependencies: { 'left-pad': '1.3.0' } }, null, 2));
  f.put('apps/api/package.json', JSON.stringify({ name: 'api', private: true, dependencies: { 'left-pad': '1.3.0' } }, null, 2));
  const tracked = () => f.git('status', '--porcelain', '--untracked-files=no');
  const before = tracked();
  const code = await runCommand(process.execPath, [pnpmPath(), 'install', '--frozen-lockfile', '--lockfile-only'], { cwd: f.root, timeout: 60000 });
  assert.notEqual(code, 0);
  assert.equal(tracked(), before);
  assert.equal(readFileSync(join(f.root, 'pnpm-lock.yaml'), 'utf8'), lockfile);
  assert.doesNotThrow(() => f.git('diff', '--quiet', '--', 'pnpm-lock.yaml'));
  assert.equal(existsSync(join(f.root, 'node_modules')), false);
});

test('manual-prod companion mapping selects cutover-apply regression suite', t => {
  const f = fixture(t);
  for (const file of ['scripts/db/manual-prod.test.mjs', 'scripts/db/manual-receipt.test.mjs', 'scripts/db/cutover-apply.test.mjs']) {
    f.put(file, "import test from 'node:test'; test('mapped', () => {});");
  }
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'mapped');
  const base = f.git('rev-parse', 'HEAD');
  f.put('scripts/db/manual-prod.mjs', 'export const manualProd = true;\n');
  assert.deepEqual(makePlan(f.root, options(base)).files, ['scripts/db/cutover-apply.test.mjs', 'scripts/db/manual-prod.test.mjs', 'scripts/db/manual-receipt.test.mjs']);
});

test('bash-path companion mapping selects checks-changed regression suite', t => {
  const f = fixture(t);
  for (const file of ['scripts/db/test-isolated.test.mjs', 'scripts/db/workflow.test.mjs', 'scripts/dev/bash-path.test.mjs', 'scripts/dev/checks-changed.test.mjs']) {
    f.put(file, "import test from 'node:test'; test('mapped', () => {});");
  }
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'mapped');
  const base = f.git('rev-parse', 'HEAD');
  f.put('scripts/db/bash-path.mjs', 'export const bashPath = true;\n');
  assert.deepEqual(makePlan(f.root, options(base)).files, ['scripts/db/test-isolated.test.mjs', 'scripts/db/workflow.test.mjs', 'scripts/dev/bash-path.test.mjs', 'scripts/dev/checks-changed.test.mjs']);
});

test('explicit --test keeps manifest preflight on lockfile drift', async t => {
  const f = fixture(t);
  for (const file of ['dev/checks-changed.mjs', 'dev/local-git.mjs', 'qa/pnpm-path.mjs', 'db/bash-path.mjs']) f.put(`scripts/${file}`, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  const selected = 'scripts/dev/marker.test.mjs';
  f.put(selected, "import test from 'node:test'; import { writeFileSync } from 'node:fs'; test('marker', () => writeFileSync('marker-ran', 'yes'));");
  f.put('package.json', JSON.stringify({ name: 'explicit-preflight-fixture', private: true }, null, 2));
  f.put('pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n');
  f.put('apps/web/package.json', JSON.stringify({ name: 'web', private: true }, null, 2));
  f.put('apps/api/package.json', JSON.stringify({ name: 'api', private: true }, null, 2));
  f.put('.gitignore', 'node_modules\n.cache\nmarker-ran\n');
  writeFixtureLockfile(f);
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'manifests');
  const base = f.git('rev-parse', 'HEAD');
  const lockfileBefore = readFileSync(join(f.root, 'pnpm-lock.yaml'), 'utf8');
  f.put('apps/web/package.json', JSON.stringify({ name: 'web', private: true, dependencies: { 'left-pad': '1.3.0' } }, null, 2));
  const trackedBeforeRun = f.git('status', '--porcelain', '--untracked-files=no');

  const planOutput = execFileSync(process.execPath, [join(f.root, 'scripts/dev/checks-changed.mjs'), '--plan', '--json', '--base', base, '--test', selected], { cwd: f.root, encoding: 'utf8' });
  const plan = JSON.parse(planOutput);
  assert.deepEqual(plan.files, [selected]);
  const dependencies = plan.decisions.find(item => item.scope === 'dependencies');
  assert.equal(dependencies.status, 'RUN');

  const trackedAfterPlan = f.git('status', '--porcelain', '--untracked-files=no');
  assert.equal(trackedAfterPlan, trackedBeforeRun);

  const log = join(f.root, 'runner.log');
  const code = await runCommand(process.execPath, [join(f.root, 'scripts/dev/checks-changed.mjs'), '--base', base, '--test', selected, '--timeout-ms', '60000'], { cwd: f.root, timeout: 90000, log });
  assert.notEqual(code, 0);
  assert.match(readFileSync(log, 'utf8'), /Manifest\/lockfile preflight failed/);
  assert.equal(existsSync(join(f.root, 'marker-ran')), false);
  assert.doesNotThrow(() => f.git('diff', '--quiet', '--', 'pnpm-lock.yaml'));
  assert.equal(existsSync(join(f.root, 'node_modules')), false);
  assert.equal(readFileSync(join(f.root, 'pnpm-lock.yaml'), 'utf8'), lockfileBefore);
  assert.equal(f.git('status', '--porcelain', '--untracked-files=no'), trackedBeforeRun);
});

test('explicit --test runs after synchronized manifest preflight', async t => {
  const f = fixture(t);
  for (const file of ['dev/checks-changed.mjs', 'dev/local-git.mjs', 'dev/focused-test-reporter.mjs', 'qa/pnpm-path.mjs', 'db/bash-path.mjs']) f.put(`scripts/${file}`, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  const selected = 'scripts/dev/marker.test.mjs';
  f.put(selected, "import test from 'node:test'; import { writeFileSync } from 'node:fs'; test('marker', () => writeFileSync('marker-ran', 'yes'));");
  f.put('package.json', JSON.stringify({ name: 'explicit-preflight-fixture', private: true }, null, 2));
  f.put('pnpm-workspace.yaml', 'packages:\n  - "apps/*"\n');
  f.put('apps/web/package.json', JSON.stringify({ name: 'web', private: true }, null, 2));
  f.put('apps/api/package.json', JSON.stringify({ name: 'api', private: true }, null, 2));
  f.put('.gitignore', 'node_modules\n.cache\nmarker-ran\n');
  writeFixtureLockfile(f);
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'manifests');
  const base = f.git('rev-parse', 'HEAD');
  f.put('apps/web/package.json', JSON.stringify({ name: 'web', private: true, description: 'changed' }, null, 2));
  const trackedBeforeRun = f.git('status', '--porcelain', '--untracked-files=no');

  const log = join(f.root, 'runner.log');
  const code = await runCommand(process.execPath, [join(f.root, 'scripts/dev/checks-changed.mjs'), '--base', base, '--test', selected, '--timeout-ms', '60000'], { cwd: f.root, timeout: 90000, log });
  assert.equal(code, 0);
  assert.equal(readFileSync(join(f.root, 'marker-ran'), 'utf8'), 'yes');
  assert.doesNotThrow(() => f.git('diff', '--quiet', '--', 'pnpm-lock.yaml'));
  assert.equal(f.git('status', '--porcelain', '--untracked-files=no'), trackedBeforeRun);
});

test('high-drift paths without doc edits emit a docs impact REVIEW decision', t => {
  const f = fixture(t);
  f.put('apps/api/src/members/members.controller.ts');
  const withoutDocs = makePlan(f.root, options(f.base));
  const review = withoutDocs.decisions.find(item => item.scope === 'docs impact');
  assert.equal(review?.status, 'REVIEW');
  assert.match(review?.reason ?? '', /docs-impact-trigger-map/);

  f.put('docs/ci-cd.md', '# CI/CD\n');
  const withDocs = makePlan(f.root, options(f.base));
  assert.equal(withDocs.decisions.find(item => item.scope === 'docs impact'), undefined);
});

test('build decisions surface theme journey prerequisites and distinguish strict reuse from fixture builds', t => {
  const f = fixture(t);
  const theme = 'tests/e2e/member-permissions/theme.spec.ts';
  const boundary = 'apps/web/test-support/server-boundary.test.mjs';
  for (const file of [theme, boundary]) f.put(file);
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'fixtures');
  const base = f.git('rev-parse', 'HEAD');
  f.put('apps/web/src/app/globals.css');
  const auto = makePlan(f.root, options(base));
  assert.deepEqual(auto.files, [theme]);
  assert.equal(auto.decisions.find(item => item.scope === 'builds').status, 'CONDITIONAL');
  assert.match(auto.decisions.find(item => item.scope === 'journey prerequisites').reason, /PostgreSQL 17/);
  const reuse = makePlan(f.root, { ...options(base), 'reuse-build': true });
  assert.equal(reuse.decisions.find(item => item.scope === 'builds').status, 'SKIP');
  assert.match(reuse.decisions.find(item => item.scope === 'builds').reason, /Strict reuse/);
  const fixturePlan = makePlan(f.root, { ...options(base), test: [boundary] });
  assert.equal(fixturePlan.decisions.find(item => item.scope === 'fixture builds').status, 'RUN');
  assert.equal(fixturePlan.decisions.some(item => item.scope === 'builds' && item.status === 'SKIP'), false);
});

test('source-only execution and plan explicitly disclose that no checks ran', t => {
  const f = fixture(t);
  for (const file of ['dev/checks-changed.mjs', 'dev/local-git.mjs', 'qa/pnpm-path.mjs', 'db/bash-path.mjs']) f.put(`scripts/${file}`, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  f.put('apps/api/src/service.ts');
  for (const flags of [[], ['--plan']]) {
    const output = execFileSync(process.execPath, [join(f.root, 'scripts/dev/checks-changed.mjs'), '--base', f.base, ...flags], { cwd: f.root, encoding: 'utf8' });
    assert.match(output, /No checks executed/);
    assert.match(output, /SEPARATE api lint\/types/);
    assert.doesNotMatch(output, /RUN api lint\/types/);
  }
});

test('business source edits select colocated tests and recommend targeted browser and database acceptance', t => {
  const f = fixture(t);
  const api = 'apps/api/src/payments/commands.spec.ts';
  const web = 'apps/web/src/app/admin/directory.test.mjs';
  const checkout = 'tests/e2e/member-permissions/cash-checkout.spec.ts';
  for (const file of [api, web, checkout]) f.put(file);
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'existing tests');
  const base = f.git('rev-parse', 'HEAD');
  f.put('apps/api/src/payments/commands.ts');
  f.put('apps/web/src/app/admin/directory.tsx');
  const plan = makePlan(f.root, options(base));
  assert.deepEqual(plan.files, [api, web]);
  assert.equal(plan.decisions.find(decision => decision.scope === 'security/database acceptance').status, 'REVIEW');
  const recommendations = plan.decisions.filter(decision => decision.scope === 'browser journey recommendation');
  assert.ok(recommendations.every(decision => decision.status === 'REVIEW'));
  assert.deepEqual(recommendations[0].commands, [
    `pnpm checks:changed --test ${checkout} --project chromium-member-permissions`,
    `pnpm checks:changed --test ${checkout} --project chromium-journey-mobile`,
  ]);
  assert.match(recommendations[0].reason, /also runs in chromium-journey-mobile/);
  assert.match(recommendations[1].commands.at(-1), /admin-directory\.spec\.ts --project chromium-journey-mobile$/);
  const explicit = makePlan(f.root, { ...options(base), test: [checkout] });
  assert.deepEqual(explicit.files, [checkout]);
  assert.equal(explicit.decisions.some(decision => decision.commands.some(command => command.includes(checkout))), false);
});

test('browser recommendations match Playwright spec availability and mobile coverage', () => {
  const config = readFileSync(new URL('../../playwright.config.ts', import.meta.url), 'utf8');
  const [, pattern] = config.match(/name: "chromium-journey-mobile",\s*testMatch: \/(.+)\//);
  const mobile = new RegExp(pattern);
  for (const [, spec, covered] of browserJourneys) {
    const file = `tests/e2e/member-permissions/${spec}.spec.ts`;
    assert.ok(existsSync(new URL(`../../${file}`, import.meta.url)), file);
    assert.equal(covered, mobile.test(file), file);
  }
  const paths = ['repayments', 'websites', 'unauthenticated'].map(name => `apps/web/src/${name}.ts`);
  assert.ok(!commandDecisions(paths, []).some(decision => decision.scope === 'browser journey recommendation'));
});

test('working-tree test additions enter the Keep Bar advisory and focused lint plan', t => {
  const f = fixture(t);
  for (const file of ['dev/checks-changed.mjs', 'dev/local-git.mjs', 'qa/pnpm-path.mjs', 'db/bash-path.mjs', 'test-delta.cjs']) {
    f.put(`scripts/${file}`, readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
  }
  const testFile = 'scripts/dev/example.test.mjs';
  f.put(testFile, "test('original', () => {});\n");
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--quiet', '-m', 'existing tests');
  const base = f.git('rev-parse', 'HEAD');
  const cases = Array.from({ length: 9 }, (_, index) => `test('case ${index}', () => {});\n`);
  f.put(testFile, cases.slice(0, 5).join(''));
  f.git('add', testFile);
  f.put(testFile, cases.join(''));
  f.put('docs/customer-domain-api-contract.yaml');
  const cli = ['scripts/dev/checks-changed.mjs', '--base', base, '--plan'];
  const run = (...flags) => execFileSync(process.execPath, [...cli, ...flags], { cwd: f.root, encoding: 'utf8' });
  assert.match(run(), /net \+8 test\(s\)/);
  f.put('scripts/dev/new test.test.mjs', "import test from 'node:test';\n\ntest('untracked', () => {});");
  assert.match(run(), /net \+9 test\(s\), net \+10 line\(s\)/);
  for (const flags of [[], ['--with-lint']]) {
    const plan = JSON.parse(run('--json', ...flags));
    for (const command of ['lint:standards', 'lint:tests', 'check:contract']) {
      assert.equal(plan.decisions.find(decision => decision.commands.includes(`pnpm ${command}`)).status, flags.length ? 'RUN' : 'SEPARATE');
    }
  }
});

test('smart quick defers expensive acceptance and final restores discovery alongside explicit tests', t => {
  const f = fixture(t);
  const unit = 'apps/web/src/card.test.mjs';
  const extra = 'scripts/dev/extra.test.mjs';
  f.put(extra);
  f.git('add', '.');
  f.git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'extra');
  const base = f.git('rev-parse', 'HEAD');
  const heavy = ['apps/api/test/a.integration.test.ts', 'tests/e2e/a.spec.ts', 'apps/web/test-support/server-boundary.test.mjs'];
  for (const path of [unit, ...heavy, 'package.json']) f.put(path);
  const quick = makePlan(f.root, { ...options(base), smart: true, quick: true });
  assert.throws(() => makePlan(f.root, { base, smart: true, test: [], name: 'one' }), /cannot narrow/);
  assert.throws(() => makePlan(f.root, { base, smart: true, quick: true, test: heavy }), /explicit database/);
  assert.deepEqual(quick.files, [unit]);
  assert.deepEqual(quick.decisions.filter(d => d.status === 'RUN').map(d => d.scope), ['tests']);
  assert.deepEqual(quick.decisions.filter(d => d.status === 'DEFER').flatMap(d => d.commands).filter(c => heavy.includes(c)).sort(), heavy.sort());
  const final = makePlan(f.root, { base, smart: true, test: [extra] });
  for (const path of [unit, extra, ...heavy]) assert.ok(final.files.includes(path));
  const commands = final.decisions.filter(d => d.status === 'RUN').flatMap(d => d.commands);
  assert.ok(commands.includes('pnpm lint:web:changed'));
  assert.ok(!commands.includes('pnpm lint:standards'));
  assert.ok(commands.includes('pnpm lint:tests'));
  assert.ok(commands.includes('pnpm typecheck:api'));
});

test('smart final flags missing app tests even when unrelated checks run', t => {
  const f = fixture(t);
  f.put('apps/api/src/handler.ts');
  f.put('apps/web/src/card.tsx');
  f.put('apps/web/src/card.test.mjs');
  f.put('scripts/dev/checks.test.mjs');
  const plan = () => makePlan(f.root, { ...options(f.base), smart: true });
  assert.deepEqual(plan().missingScopes, ['api']);
  f.put('apps/api/test/handler.e2e-spec.ts');
  assert.deepEqual(plan().missingScopes, []);
});
