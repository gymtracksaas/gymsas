import test from 'node:test';
import assert from 'node:assert/strict';
import { delimiter, join, relative } from 'node:path';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { CAPABILITIES, STATUS, buildReport, findOnPath, formatJson, formatText, invalidWebEnvLinks, localEnvironmentFilePresence, parseArguments, run, versionSatisfies } from './doctor.mjs';

test('Windows command discovery handles Path casing and native executable extensions', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-doctor-'));
  try {
    const executable = join(directory, 'git.exe');
    writeFileSync(executable, '', { mode: 0o755 });
    assert.equal(findOnPath('git', { Path: directory }, 'win32'), executable);
    assert.equal(findOnPath('missing', { Path: directory }, 'win32'), null);
    assert.equal(findOnPath('git', { PATH: directory }, 'linux'), null);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

const full = { present: true, version: '1.0.0', path: '/usr/bin/tool' };

test('command discovery skips relative PATH entries', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-doctor-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const executable = join(directory, 'git');
  writeFileSync(executable, '', { mode: 0o755 });
  const relativeDirectory = relative(process.cwd(), directory);
  assert.equal(findOnPath('git', { PATH: relativeDirectory }), null);
  assert.equal(findOnPath('git', { PATH: [relativeDirectory, directory].join(delimiter) }), executable);
});

function baseDeps(overrides = {}) {
  return {
    homeDir: '/home/dev',
    platform: 'linux/x64',
    repoRoot: '/workspace/gymsas',
    requirements: {
      nodeEngine: '24.18.x',
      packageManager: 'pnpm@11.15.0',
      pnpmPin: '11.15.0',
      nvmrc: '24.18.0',
      supabaseCliPin: '2.118.0',
    },
    runtime: {
      node: { present: true, version: 'v24.18.0' },
      pnpm: { present: true, version: '11.15.0', path: '/usr/bin/pnpm' },
      git: { present: true, version: '2.34.1', path: '/usr/bin/git', isCheckout: true, topLevel: '/workspace/gymsas', branch: 'chore/45-x' },
    },
    tools: { bash: full, curl: full, jq: full, python3: full, sops: full, age: full },
    pythonYaml: { present: true, version: '6.0.3' },
    postgres: { binDir: '/usr/lib/postgresql/17/bin', override: false, exists: true, binaries: { initdb: true, pg_ctl: true, psql: true } },
    paths: { tmpDir: { path: '/tmp', present: true, writable: true } },
    files: {
      packageJson: true,
      lockfile: true,
      apiNodeModules: true,
      webNodeModules: true,
      chromium: true,
      isolatedTestScript: true,
      supabaseWrapper: true,
      migrationRunner: true,
      deliveryCoordinator: true,
      sonarDiagnosticScript: true,
      sonarCredentialFile: false,
    },
    localEnvFiles: [{ name: 'apps/api/.env', present: false }, { name: 'apps/web/.env.local', present: false }],
    credentials: {},
    config: {
      sibling: { path: '/workspace/gymsas-config', present: true },
      ageIdentity: { present: true, source: '~/.config/sops/age/keys.txt' },
    },
    ...overrides,
  };
}

test('doctor identifies local env files and broken or unsafe web dotenv links', t => {
  const temporary = mkdtempSync(join(tmpdir(), 'gymtrack-doctor-env-'));
  t.after(() => rmSync(temporary, { recursive: true, force: true }));
  const root = join(temporary, 'repo');
  mkdirSync(join(root, 'apps/api'), { recursive: true });
  mkdirSync(join(root, 'apps/web'), { recursive: true });
  writeFileSync(join(root, 'fixture.txt'), 'synthetic');
  writeFileSync(join(temporary, 'outside.txt'), 'synthetic');
  symlinkSync('../../missing.txt', join(root, 'apps/api/.env'), 'file');
  symlinkSync('../../fixture.txt', join(root, 'apps/web/.env'), 'file');
  symlinkSync('../../missing.txt', join(root, 'apps/web/.env.local'), 'file');
  symlinkSync('../../../outside.txt', join(root, 'apps/web/.env.production'), 'file');
  symlinkSync(join(root, 'apps/api'), join(root, 'apps/web/.env.test'), 'junction');
  assert.deepEqual(localEnvironmentFilePresence(root), [
    { name: 'apps/api/.env', present: false, kind: 'broken-symlink' },
    { name: 'apps/web/.env.local', present: false, kind: 'broken-symlink' },
  ]);
  const invalidLinks = invalidWebEnvLinks(root);
  assert.deepEqual(invalidLinks, ['apps/web/.env.local', 'apps/web/.env.production', 'apps/web/.env.test']);
  const report = buildReport(baseDeps({ files: { ...baseDeps().files, invalidWebEnvLinks: invalidLinks } }));
  assert.equal(statusOf(report, 'browserJourneys'), STATUS.MISSING);
  assert.match(formatText(report), /Must resolve to regular files inside the checkout: apps\/web\/\.env\.local/);
  assert.equal(report.result.exitCode, 0);
});

const absent = { present: false, version: null, path: null };

function statusOf(report, capability) {
  return report.capabilities[capability].status;
}

function detailOf(report, capability, id) {
  const item = report.capabilities[capability].checks.find(entry => entry.id === id);
  assert.ok(item, `expected check ${id} in ${capability}`);
  return item;
}

test('a complete environment reports every capability and core passes', () => {
  const report = buildReport(baseDeps());
  assert.deepEqual(Object.keys(report.capabilities).sort(), [...CAPABILITIES].sort());
  assert.equal(statusOf(report, 'applicationDevelopment'), STATUS.READY);
  assert.equal(statusOf(report, 'isolatedDatabaseTests'), STATUS.READY);
  assert.equal(statusOf(report, 'configEditing'), STATUS.UNVERIFIED);
  assert.equal(report.result.exitCode, 0);
  assert.equal(report.result.corePrerequisitesPass, true);
});

test('optional tool gaps never flip application development', () => {
  const scenarios = {
    'postgres absent': { postgres: { ...baseDeps().postgres, exists: false, binaries: { initdb: false, pg_ctl: false, psql: false } } },
    'sonar access absent': { files: { ...baseDeps().files, sonarCredentialFile: false }, credentials: {} },
    'sops and age absent': { tools: { ...baseDeps().tools, sops: absent, age: absent } },
    'config sibling absent': { config: { sibling: { path: '/workspace/gymsas-config', present: false }, ageIdentity: { present: false, source: 'SOPS_AGE_KEY_FILE' } } },
    'api dependencies absent': { files: { ...baseDeps().files, apiNodeModules: false } },
    'github token absent': {},
  };
  for (const [name, overrides] of Object.entries(scenarios)) {
    const report = buildReport(baseDeps(overrides));
    assert.equal(statusOf(report, 'applicationDevelopment'), STATUS.READY, `${name} must not block core development`);
    assert.equal(report.result.exitCode, 0, `${name} must not fail the exit code`);
  }
});

test('optional gaps are still reported honestly in their own capability', () => {
  const noPostgres = buildReport(baseDeps({ postgres: { ...baseDeps().postgres, exists: false, binaries: { initdb: false, pg_ctl: false, psql: false } } }));
  assert.equal(statusOf(noPostgres, 'isolatedDatabaseTests'), STATUS.MISSING);
  assert.match(detailOf(noPostgres, 'isolatedDatabaseTests', 'postgres binaries').detail, /initdb, pg_ctl and psql/);

  const noSops = buildReport(baseDeps({ tools: { ...baseDeps().tools, sops: absent, age: absent } }));
  assert.equal(statusOf(noSops, 'configEditing'), STATUS.MISSING);

  const noSonar = buildReport(baseDeps({ files: { ...baseDeps().files, sonarDiagnosticScript: false } }));
  assert.equal(statusOf(noSonar, 'sonarDiagnostics'), STATUS.MISSING);

  const noGithubToken = buildReport(baseDeps());
  assert.equal(statusOf(noGithubToken, 'githubReview'), STATUS.MISSING);
});

test('GYMTRACK_TEST_PG_BIN overrides the default PostgreSQL binary directory', () => {
  const report = buildReport(baseDeps({
    postgres: { binDir: '/opt/pg17/bin', override: true, exists: true, binaries: { initdb: true, pg_ctl: true, psql: true } },
  }));
  const detail = detailOf(report, 'isolatedDatabaseTests', 'postgres binaries').detail;
  assert.match(detail, /\/opt\/pg17\/bin/);
  assert.match(detail, /GYMTRACK_TEST_PG_BIN/);
});

test('a wrong node version is detected against engines and .nvmrc', () => {
  const report = buildReport(baseDeps({ runtime: { ...baseDeps().runtime, node: { present: true, version: 'v20.11.1' } } }));
  assert.equal(statusOf(report, 'applicationDevelopment'), STATUS.MISSING);
  const detail = detailOf(report, 'applicationDevelopment', 'node').detail;
  assert.match(detail, /v20\.11\.1/);
  assert.match(detail, /24\.18\.x/);
  assert.match(detail, /\.nvmrc pins 24\.18\.0/);
  assert.equal(report.result.exitCode, 1);
});

test('a wrong pnpm version is detected against the packageManager pin', () => {
  const report = buildReport(baseDeps({ runtime: { ...baseDeps().runtime, pnpm: { present: true, version: '9.12.0', path: '/usr/bin/pnpm' } } }));
  assert.equal(statusOf(report, 'applicationDevelopment'), STATUS.MISSING);
  assert.match(detailOf(report, 'applicationDevelopment', 'pnpm').detail, /9\.12\.0/);
  assert.match(detailOf(report, 'applicationDevelopment', 'pnpm').detail, /11\.15\.0/);
});

test('missing node or pnpm is reported as missing with a requirement hint', () => {
  const noPnpm = buildReport(baseDeps({ runtime: { ...baseDeps().runtime, pnpm: absent } }));
  assert.equal(statusOf(noPnpm, 'applicationDevelopment'), STATUS.MISSING);
  assert.match(detailOf(noPnpm, 'applicationDevelopment', 'pnpm').detail, /pinned packageManager/);
});

test('an unreadable version requirement is unverified rather than ready', () => {
  const report = buildReport(baseDeps({ requirements: { ...baseDeps().requirements, nodeEngine: null, pnpmPin: null } }));
  assert.equal(statusOf(report, 'applicationDevelopment'), STATUS.UNVERIFIED);
  assert.equal(statusOf(report, 'applicationDevelopment') !== STATUS.READY, true);
  assert.match(detailOf(report, 'applicationDevelopment', 'node').detail, /engines\.node could not be read/);
});

test('a non-git directory is missing even when git is installed', () => {
  const report = buildReport(baseDeps({ runtime: { ...baseDeps().runtime, git: { present: true, version: '2.34.1', path: '/usr/bin/git', isCheckout: false, topLevel: null, branch: null } } }));
  assert.equal(statusOf(report, 'applicationDevelopment'), STATUS.MISSING);
  assert.match(detailOf(report, 'applicationDevelopment', 'git').detail, /not a git checkout/);
});

test('an absent temp directory is missing and an unwritable one is unverified', () => {
  const missing = buildReport(baseDeps({ paths: { tmpDir: { path: '/tmp', present: false, writable: false } } }));
  assert.equal(statusOf(missing, 'isolatedDatabaseTests'), STATUS.MISSING);
  assert.match(detailOf(missing, 'isolatedDatabaseTests', 'temp directory').detail, /unusable/);

  const unwritable = buildReport(baseDeps({ paths: { tmpDir: { path: '/tmp', present: true, writable: false } } }));
  assert.equal(statusOf(unwritable, 'isolatedDatabaseTests'), STATUS.UNVERIFIED);
  assert.match(detailOf(unwritable, 'isolatedDatabaseTests', 'temp directory').detail, /not writable/);
});

test('missing PostgreSQL binaries are missing, not silently ok', () => {
  const partial = buildReport(baseDeps({ postgres: { binDir: '/usr/lib/postgresql/17/bin', override: false, exists: true, binaries: { initdb: true, pg_ctl: false, psql: true } } }));
  assert.equal(statusOf(partial, 'isolatedDatabaseTests'), STATUS.MISSING);
  assert.match(detailOf(partial, 'isolatedDatabaseTests', 'postgres binaries').detail, /pg_ctl/);
});

test('Sonar diagnostics need the repo command and network access, never a CLI or a credential', () => {
  const report = buildReport(baseDeps({ files: { ...baseDeps().files, sonarCredentialFile: false }, credentials: {} }));
  assert.equal(statusOf(report, 'sonarDiagnostics'), STATUS.READY);
  assert.equal(detailOf(report, 'sonarDiagnostics', 'sonarqube credential').status, STATUS.READY);
  assert.match(detailOf(report, 'sonarDiagnostics', 'sonar repo command').detail, /Node fetch/);
  assert.match(detailOf(report, 'sonarDiagnostics', 'sonar repo command').detail, /no Sonar CLI/);
  assert.match(detailOf(report, 'sonarDiagnostics', 'sonarqube credential').detail, /ignored Sonar credential file/);
  assert.equal(statusOf(report, 'applicationDevelopment'), STATUS.READY);
});

test('a migration credential never authorizes a DEV schema write', () => {
  const report = buildReport(baseDeps({ credentials: { MIGRATION_DATABASE_URL: 'postgres://migrator:hunter2@db.example.invalid:5432/postgres' } }));
  assert.equal(statusOf(report, 'remoteDevMigrations'), STATUS.NOT_AUTHORIZED);
  assert.equal(detailOf(report, 'remoteDevMigrations', 'dev schema write authorization').status, STATUS.NOT_AUTHORIZED);
  assert.equal(detailOf(report, 'remoteDevMigrations', 'migration credential').status, STATUS.UNVERIFIED);
  assert.match(detailOf(report, 'remoteDevMigrations', 'dev schema write authorization').detail, /pnpm db:apply:dev/);
});

test('missing migration credentials are reported separately from operator authorization', () => {
  const report = buildReport(baseDeps());
  assert.equal(detailOf(report, 'remoteDevMigrations', 'migration credential').status, STATUS.MISSING);
  assert.equal(detailOf(report, 'remoteDevMigrations', 'dev schema write authorization').status, STATUS.NOT_AUTHORIZED);
  assert.match(detailOf(report, 'remoteDevMigrations', 'dev schema write authorization').detail, /pnpm db:apply:dev/);
  assert.equal(report.result.exitCode, 0);
});

test('missing migration tooling outranks the authorization statement', () => {
  const report = buildReport(baseDeps({ files: { ...baseDeps().files, supabaseWrapper: false, migrationRunner: false } }));
  assert.equal(statusOf(report, 'remoteDevMigrations'), STATUS.MISSING);
  assert.match(detailOf(report, 'remoteDevMigrations', 'supabase wrapper').detail, /no global install is needed/);
});

test('an absent Supabase CLI pin is missing, not assumed', () => {
  const report = buildReport(baseDeps({ requirements: { ...baseDeps().requirements, supabaseCliPin: null } }));
  assert.equal(statusOf(report, 'remoteDevMigrations'), STATUS.MISSING);
  assert.match(detailOf(report, 'remoteDevMigrations', 'supabase CLI').detail, /version file is absent/);
});

test('credential presence alone never reaches READY for sonar or github review', () => {
  const sonar = buildReport(baseDeps({ files: { ...baseDeps().files, sonarCredentialFile: false }, credentials: { SONARQUBE_CLI_TOKEN: 'sqp_2f0a', SONARQUBE_CLI_ORG: 'trackgym101' } }));
  assert.equal(detailOf(sonar, 'sonarDiagnostics', 'sonarqube credential').status, STATUS.UNVERIFIED);
  assert.equal(statusOf(sonar, 'sonarDiagnostics'), STATUS.UNVERIFIED);
  assert.match(detailOf(sonar, 'sonarDiagnostics', 'sonarqube credential').detail, /SONARQUBE_CLI_TOKEN/);
  assert.match(detailOf(sonar, 'sonarDiagnostics', 'sonar repo command').detail, /no Sonar CLI/);

  const legacy = buildReport(baseDeps({ credentials: { SONARQUBE_TOKEN: 'sqp_legacy', SONARQUBE_ORG: 'trackgym101' } }));
  assert.match(detailOf(legacy, 'sonarDiagnostics', 'sonarqube credential').detail, /SONARQUBE_TOKEN/);

  const github = buildReport(baseDeps({ credentials: { GH_TOKEN: 'ghp_abc123' } }));
  assert.equal(detailOf(github, 'githubReview', 'github api token').status, STATUS.UNVERIFIED);
  assert.equal(statusOf(github, 'githubReview'), STATUS.UNVERIFIED);
});

test('no credential value, env file content or credentialed URL reaches either output format', () => {
  const deps = baseDeps({
    repoRoot: '/home/dev/private/gymsas',
    localEnvFiles: [{ name: '.env', present: true, contents: 'DATABASE_URL=postgres://app:s3cr3t-pw@db.internal:5432/gymtrack' }],
    credentials: {
      MIGRATION_DATABASE_URL: 'postgres://migrator:hunter2@db.example.invalid:5432/postgres',
      GH_TOKEN: 'ghp_super-secret-token',
      SONARQUBE_CLI_TOKEN: 'sqp_super_secret_sonar_token',
      SOPS_AGE_KEY: 'AGE-SECRET-KEY-1QP7XHF9ZKQTDMQ4RSKLMDEADBEEFCAFE0',
    },
  });
  const report = buildReport(deps);
  const forbidden = ['hunter2', 'ghp_super-secret-token', 'sqp_super_secret_sonar_token', 'AGE-SECRET-KEY', 's3cr3t-pw', 'db.internal', 'db.example.invalid'];
  for (const output of [formatJson(report), formatText(report)]) {
    for (const secret of forbidden) assert.ok(!output.includes(secret), `output leaked ${secret}`);
    assert.doesNotMatch(output, /:\/\/[^\s/@]*@/);
    assert.doesNotMatch(output, /DATABASE_URL=/);
  }
});

test('redaction rewrites credentialed URLs and the home directory even when they appear in a detail', () => {
  const report = buildReport(baseDeps({
    repoRoot: '/home/dev/gymsas',
    postgres: { binDir: 'postgres://role:letmein@db.example.invalid/pg', override: true, exists: false, binaries: { initdb: false, pg_ctl: false, psql: false } },
  }));
  const output = formatText(report);
  assert.doesNotMatch(output, /letmein/);
  assert.doesNotMatch(output, /:\/\/(?!\*\*\*@)[^\s/@]+@/);
  assert.ok(output.includes('postgres://***@'), 'userinfo should be replaced with ***');
  assert.ok(!output.includes('/home/dev'), 'home directory should be shortened to ~');
  assert.ok(output.includes('~'));
});

test('JSON output parses and exposes the declared capabilities and four statuses', () => {
  const report = buildReport(baseDeps({ credentials: { GH_TOKEN: 'ghp_abc', MIGRATION_DATABASE_URL: 'postgres://u:p@h/db' } }));
  const parsed = JSON.parse(formatJson(report));
  assert.deepEqual(Object.keys(parsed.capabilities).sort(), [...CAPABILITIES].sort());
  const allowed = new Set(Object.values(STATUS));
  for (const name of CAPABILITIES) {
    assert.ok(allowed.has(parsed.capabilities[name].status), `${name} status outside the vocabulary`);
    for (const item of parsed.capabilities[name].checks) assert.ok(allowed.has(item.status));
  }
  assert.ok(allowed.has(parsed.result.coreToolchainStatus));
});

test('text output groups every capability and ends with a RESULT section', () => {
  const output = formatText(buildReport(baseDeps()));
  for (const name of CAPABILITIES) assert.ok(output.includes(name), `text output omitted ${name}`);
  const result = output.slice(output.indexOf('RESULT'));
  assert.ok(result.includes('applicationDevelopment'));
  assert.ok(result.includes('core prerequisites'));
  assert.doesNotMatch(output, /[\u{1F300}-\u{1FAFF}\u{2700}-\u{27BF}]/u);
});

test('argument parsing accepts only the documented contract', () => {
  assert.deepEqual(parseArguments([]), { kind: 'run', json: false });
  assert.deepEqual(parseArguments(['--json']), { kind: 'run', json: true });
  assert.equal(parseArguments(['--help']).kind, 'usage');
  for (const argv of [['--bogus'], ['json'], ['extra'], ['--json', 'extra'], ['--JSON']]) {
    assert.equal(parseArguments(argv).kind, 'error', `${argv.join(' ')} should be rejected`);
  }
});

test('invalid arguments exit 2 without producing a report', () => {
  const collected = [];
  const io = { out: text => collected.push(text), err: text => collected.push(text) };
  assert.equal(run(['--bogus'], io), 2);
  assert.equal(run(['--json', 'positional'], io), 2);
  assert.ok(!collected.join('').includes('RESULT'));
  assert.match(collected.join(''), /Usage: pnpm run doctor/);
});

test('--help exits 0 and prints usage on stdout only', () => {
  const out = [];
  const err = [];
  assert.equal(run(['--help'], { out: text => out.push(text), err: text => err.push(text) }), 0);
  assert.match(out.join(''), /Usage: pnpm run doctor/);
  assert.equal(err.join(''), '');
});

test('versionSatisfies handles ranges, wildcards and unreadable input', () => {
  assert.equal(versionSatisfies('v24.18.0', '24.18.x'), true);
  assert.equal(versionSatisfies('24.18.5', '24.18.0'), false);
  assert.equal(versionSatisfies('11.15.0', '11.15.0'), true);
  assert.equal(versionSatisfies('11.15.1', '11.15.0'), false);
  assert.equal(versionSatisfies('24.19.0', '^24.18.0'), true);
  assert.equal(versionSatisfies('25.0.0', '^24.18.0'), false);
  assert.equal(versionSatisfies('24.18.9', '>=24.18.0'), true);
  assert.equal(versionSatisfies('24.17.9', '>=24.18.0'), false);
  assert.equal(versionSatisfies('unknown', '24.18.x'), null);
  assert.equal(versionSatisfies('24.18.0', ''), null);
  assert.equal(versionSatisfies('24.18.0', 'not-a-range'), null);
});

test('the collectDeps path reports this repository without depending on runner state', () => {
  const out = [];
  const code = run(['--json'], { out: text => out.push(text), err: text => out.push(text) });
  const parsed = JSON.parse(out.join(''));
  assert.ok(code === 0 || code === 1, 'core prerequisites must resolve to exit 0 or 1');
  assert.equal(parsed.result.exitCode, code);
  assert.deepEqual(Object.keys(parsed.capabilities).sort(), [...CAPABILITIES].sort());
  assert.equal(parsed.requirements.nvmrc, '24.24.0');
  assert.equal(parsed.requirements.supabaseCliPin, '2.118.0');
  assert.match(parsed.requirements.nodeEngine, /^24\.24/);
  assert.match(parsed.requirements.pnpmPin, /^11\./);
  assert.equal(Object.hasOwn(parsed.requirements, 'sonarqubeCliPin'), false);
  for (const file of parsed.localEnvFiles) assert.deepEqual(Object.keys(file).sort(), ['kind', 'name', 'present']);
});

test('doctor reports missing Chromium without blocking the core toolchain', () => {
  const report = buildReport(baseDeps({ files: { ...baseDeps().files, chromium: false } }));
  assert.equal(detailOf(report, 'browserJourneys', 'chromium').status, STATUS.MISSING);
  assert.equal(statusOf(report, 'browserJourneys'), STATUS.MISSING);
  assert.equal(report.result.exitCode, 0);
});
