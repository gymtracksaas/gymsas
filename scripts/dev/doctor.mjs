import { spawnSync } from 'node:child_process';
import { accessSync, constants, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bashPath } from '../db/bash-path.mjs';
import { describeMachine } from './infisical.mjs';

export const STATUS = Object.freeze({
  READY: 'READY',
  MISSING: 'MISSING',
  UNVERIFIED: 'UNVERIFIED',
  NOT_AUTHORIZED: 'NOT_AUTHORIZED',
});

export const CAPABILITIES = Object.freeze([
  'applicationDevelopment',
  'isolatedDatabaseTests',
  'browserJourneys',
  'remoteDevMigrations',
  'githubReview',
  'sonarDiagnostics',
  'configEditing',
]);

export const USAGE = [
  'Usage: pnpm run doctor [--json]',
  '',
  'Read-only developer environment report for independent capabilities:',
  CAPABILITIES.join(', ') + '.',
  '',
  'The doctor never installs, downloads, decrypts or connects to anything,',
  'and never prints a credential value or the contents of an environment file.',
  '',
  'Exit codes: 0 core application-development prerequisites pass,',
  '1 core prerequisites fail, 2 invalid arguments.',
].join('\n');

const GROUPS = Object.freeze([
  { capability: 'applicationDevelopment', title: 'core (application development)' },
  { capability: 'isolatedDatabaseTests', title: 'database (disposable loopback cluster)' },
  { capability: 'browserJourneys', title: 'browser journeys (isolated Playwright)' },
  { capability: 'remoteDevMigrations', title: 'remote migrations (shared DEV)' },
  { capability: 'githubReview', title: 'github review evidence' },
  { capability: 'sonarDiagnostics', title: 'sonar diagnostics' },
  { capability: 'configEditing', title: 'config editing (sibling gymsas-config)' },
]);

const SEVERITY = Object.freeze([STATUS.READY, STATUS.UNVERIFIED, STATUS.MISSING]);

const LABELS = Object.freeze({
  [STATUS.READY]: 'ok',
  [STATUS.MISSING]: 'missing',
  [STATUS.UNVERIFIED]: 'unverified',
  [STATUS.NOT_AUTHORIZED]: 'not authorized',
});

const CREDENTIAL_NAMES = Object.freeze([
  'MIGRATION_DATABASE_URL',
  'GH_TOKEN',
  'SONARQUBE_CLI_TOKEN',
  'SONARQUBE_CLI_ORG',
  'SONARQUBE_TOKEN',
  'SONARQUBE_ORG',
  'SOPS_AGE_KEY_FILE',
  'SOPS_AGE_KEY',
]);

const NOTES = Object.freeze({
  applicationDevelopment: {
    [STATUS.READY]: 'core toolchain only; database, sonar and config tooling are reported separately',
    [STATUS.MISSING]: 'core prerequisites are missing; ordinary application development is blocked',
    [STATUS.UNVERIFIED]: 'a core prerequisite could not be compared with the repository requirement',
  },
  isolatedDatabaseTests: {
    [STATUS.READY]: 'runs scripts/db/test-isolated.sh against a disposable loopback cluster; no hosted credentials',
    [STATUS.MISSING]: 'the disposable PostgreSQL 17 toolchain or its driver script is unavailable',
    [STATUS.UNVERIFIED]: 'a prerequisite exists but its usability was not proven without creating files',
  },
  browserJourneys: {
    [STATUS.READY]: 'local prerequisites present; the runner checks selection and ports and launches Chromium',
    [STATUS.MISSING]: 'install missing prerequisites before running pnpm qa:journeys',
    [STATUS.UNVERIFIED]: 'the doctor could not verify a local prerequisite without running the journey',
  },
  remoteDevMigrations: {
    [STATUS.MISSING]: 'migration tooling or MIGRATION_DATABASE_URL is absent; ordinary development remains available and remote migration planning may be limited',
    [STATUS.UNVERIFIED]: 'migration tooling exists but a pin or file could not be read, or credential reachability was not checked',
    [STATUS.NOT_AUTHORIZED]: 'shared DEV schema writes are not authorized from this workstation',
  },
  githubReview: {
    [STATUS.MISSING]: 'a prerequisite for reading PR review evidence is absent',
    [STATUS.UNVERIFIED]: 'read-only tooling is present; token scope and API reachability stay unverified because the doctor never connects',
    [STATUS.READY]: 'read-only tooling is present; token scope and API reachability stay unverified because the doctor never connects',
  },
  sonarDiagnostics: {
    [STATUS.MISSING]: 'the repo diagnostic command is unavailable; ordinary app development remains available',
    [STATUS.UNVERIFIED]: 'the repo diagnostic command is available; network access, the optional credential and analysis freshness are checked only when it runs',
    [STATUS.READY]: 'the repo diagnostic command is available; public results need no credential; network access and analysis freshness still need live verification',
  },
  configEditing: {
    [STATUS.MISSING]: 'sops, age, an age identity or the sibling gymsas-config checkout is absent',
    [STATUS.UNVERIFIED]: 'editing tooling is present; decryption is never attempted, so key usability stays unverified',
  },
});

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(value ?? '').trim());
  return match ? match.slice(1, 4).map(Number) : null;
}

function compareParts(left, right) {
  for (const index of [0, 1, 2]) {
    if (left[index] !== right[index]) return left[index] < right[index] ? -1 : 1;
  }
  return 0;
}

function wildcardSatisfies(found, tokens) {
  for (const [index, token] of tokens.entries()) {
    if (token === 'x' || token === 'X' || token === '*') continue;
    if (found[index] !== Number(token)) return false;
  }
  return true;
}

export function versionSatisfies(version, range) {
  const found = parseVersion(version);
  const specification = typeof range === 'string' ? range.trim() : '';
  if (!found || !specification) return null;
  const prefix = /^(\^|~|>=|<=|>|<|=)/.exec(specification)?.[0] ?? '';
  const operator = prefix || '=';
  const targetSpec = specification.slice(prefix.length).trimStart();
  if (!/^.+$/.test(targetSpec)) return null;
  const tokens = targetSpec.split('.');
  const wildcard = tokens.some(token => token === 'x' || token === 'X' || token === '*');
  if (operator === '=' && wildcard) return wildcardSatisfies(found, tokens);
  const target = parseVersion(targetSpec);
  if (!target) return null;
  const order = compareParts(found, target);
  if (operator === '=') return order === 0;
  if (operator === '>=') return order >= 0;
  if (operator === '<=') return order <= 0;
  if (operator === '>') return order > 0;
  if (operator === '<') return order < 0;
  if (operator === '~') return order >= 0 && found[0] === target[0] && found[1] === target[1];
  if (operator === '^') return order >= 0 && found[0] === target[0];
  return null;
}

export function parseArguments(argv) {
  let json = false;
  for (const argument of [...argv]) {
    if (argument === '--json') json = true;
    else if (argument === '--help' || argument === '-h') return { kind: 'usage' };
    else return { kind: 'error', message: `unrecognised argument: ${argument.replace(/[^\w.:/-]/g, '?')}` };
  }
  return { kind: 'run', json };
}

export function buildReport(deps) {
  const credentials = credentialPresence(deps.credentials);
  const capabilities = {
    applicationDevelopment: applicationDevelopment(deps),
    isolatedDatabaseTests: isolatedDatabaseTests(deps),
    browserJourneys: browserJourneys(deps),
    remoteDevMigrations: remoteDevMigrations(deps, credentials),
    githubReview: githubReview(deps, credentials),
    sonarDiagnostics: sonarDiagnostics(deps, credentials),
    configEditing: configEditing(deps),
  };
  const coreStatus = capabilities.applicationDevelopment.status;
  return redactReport({
    tool: 'scripts/dev/doctor.mjs',
    platform: deps.platform,
    repoRoot: deps.repoRoot,
    requirements: deps.requirements,
    runtime: { node: deps.runtime.node.version, pnpm: deps.runtime.pnpm.version ?? null },
    devSettings: deps.devSettings ?? null,
    localEnvFiles: (deps.localEnvFiles ?? []).map(file => ({ name: file.name, present: Boolean(file.present), kind: file.kind ?? (file.present ? 'file' : 'missing') })),
    capabilities,
    result: {
      coreToolchainStatus: coreStatus,
      corePrerequisitesPass: coreStatus === STATUS.READY,
      exitCode: coreStatus === STATUS.READY ? 0 : 1,
    },
  }, secretValues(deps.credentials), deps.homeDir);
}

export function formatText(report) {
  const lines = [];
  lines.push('Gymtrack developer environment doctor (read-only; installs nothing, connects to nothing, decrypts nothing)');
  lines.push(`platform ${report.platform}  node ${report.runtime.node}  pnpm ${report.runtime.pnpm ?? 'missing'}  repo ${report.repoRoot}`);
  for (const group of GROUPS) {
    const capability = report.capabilities[group.capability];
    lines.push('');
    lines.push(`${group.title}: ${LABELS[capability.status]}`);
    for (const item of capability.checks) {
      lines.push(`  ${pad(item.label, 28)}${pad(LABELS[item.status], 15)}${item.detail}`);
    }
    if (capability.status !== STATUS.READY) lines.push(`  ${pad('', 28)}${capability.note}`);
  }
  lines.push('');
  if (report.devSettings) lines.push(`DEV settings: ${report.devSettings}`);
  lines.push(`local environment files: ${describeEnvFiles(report.localEnvFiles)}`);
  lines.push('');
  lines.push('RESULT');
  for (const group of GROUPS) {
    const capability = report.capabilities[group.capability];
    lines.push(`  ${pad(group.capability, 24)}${LABELS[capability.status]}`);
  }
  lines.push(`  ${pad('core prerequisites', 24)}${report.result.corePrerequisitesPass ? 'pass' : 'fail'} (exit ${report.result.exitCode})`);
  lines.push(`  ${pad('result', 24)}${report.result.corePrerequisitesPass ? 'ready' : 'blocked'}`);
  return `${lines.join('\n')}\n`;
}

export function formatJson(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}

const defaultIo = {
  out: text => process.stdout.write(text),
  err: text => process.stderr.write(text),
};

export function run(argv, io = defaultIo) {
  const parsed = parseArguments(argv);
  if (parsed.kind === 'usage') {
    io.out(`${USAGE}\n`);
    return 0;
  }
  if (parsed.kind === 'error') {
    io.err(`${parsed.message}\n${USAGE}\n`);
    return 2;
  }
  const report = buildReport(collectDeps());
  io.out(parsed.json ? formatJson(report) : formatText(report));
  return report.result.exitCode;
}

function applicationDevelopment(deps) {
  const checks = [
    gitCheckoutCheck(deps),
    nodeCheck(deps),
    pnpmCheck(deps),
    toolCheck('bash', 'bash', deps.tools.bash),
    toolCheck('curl', 'curl', deps.tools.curl),
    toolCheck('jq', 'jq', deps.tools.jq),
    pythonCheck(deps),
    repositoryCheck(deps),
  ];
  return capability(worstStatus(checks), checks, 'applicationDevelopment');
}

function isolatedDatabaseTests(deps) {
  const checks = [
    postgresCheck(deps),
    tempDirectoryCheck(deps),
    toolCheck('bash', 'bash', deps.tools.bash),
    fileCheck('isolated test script', 'scripts/db/test-isolated.sh', deps.files.isolatedTestScript),
    fileCheck('api dependencies', 'apps/api/node_modules', deps.files.apiNodeModules, 'run pnpm install --frozen-lockfile before the isolated suite'),
  ];
  return capability(worstStatus(checks), checks, 'isolatedDatabaseTests');
}

function browserJourneys(deps) {
  const invalidLinks = deps.files.invalidWebEnvLinks ?? [];
  const checks = [
    postgresCheck(deps),
    tempDirectoryCheck(deps),
    fileCheck('api dependencies', 'apps/api/node_modules', deps.files.apiNodeModules),
    fileCheck('web dependencies', 'apps/web/node_modules', deps.files.webNodeModules),
    fileCheck('chromium', 'Playwright Chromium', deps.files.chromium, 'if missing, run pnpm exec playwright install chromium'),
    check('web env links', 'web dotenv symlinks', invalidLinks.length ? STATUS.MISSING : STATUS.READY,
      invalidLinks.length ? `Must resolve to regular files inside the checkout: ${invalidLinks.join(', ')}` : 'No invalid web dotenv symlinks'),
  ];
  return capability(worstStatus(checks), checks, 'browserJourneys');
}

function remoteDevMigrations(deps, credentials) {
  const tooling = [
    pinCheck('supabase CLI', 'supabase CLI pin', deps.requirements.supabaseCliPin, /^\d+\.\d+\.\d+$/),
    fileCheck('supabase wrapper', 'scripts/db/supabase.sh', deps.files.supabaseWrapper, 'the wrapper pins the CLI itself, so no global install is needed'),
    toolCheck('bash', 'bash', deps.tools.bash),
    fileCheck('migration runner', 'scripts/db/run-cli.mjs', deps.files.migrationRunner),  ];
  const authorization = check(
    'dev schema write authorization',
    'shared DEV write authorization',
    STATUS.NOT_AUTHORIZED,
    credentials.MIGRATION_DATABASE_URL
      ? 'MIGRATION_DATABASE_URL is present but never used here; credential presence is not proof that a migration is ready. Follow docs/database-migrations.md and run pnpm db:apply:dev for your own pull request once its gates pass.'
      : 'MIGRATION_DATABASE_URL is not set; run commands through pnpm env:run MIGRATION_DATABASE_URL, then follow docs/database-migrations.md and pnpm db:apply:dev once the gates pass.',
  );
  const credential = credentials.MIGRATION_DATABASE_URL
    ? check('migration credential', 'migration credential presence', STATUS.UNVERIFIED, 'MIGRATION_DATABASE_URL is present (value never shown); the doctor does not test reachability or infer authorization')
    : check('migration credential', 'migration credential presence', STATUS.MISSING, 'MIGRATION_DATABASE_URL is absent; ordinary local development and migration planning remain available');
  const checks = [...tooling, credential, authorization];
  return capability(remoteStatus(tooling), checks, 'remoteDevMigrations');
}

function githubReview(deps, credentials) {
  const checks = [
    gitCheckoutCheck(deps),
    toolCheck('curl', 'curl', deps.tools.curl),
    toolCheck('jq', 'jq', deps.tools.jq),
    credentials.GH_TOKEN
      ? check('github api token', 'github api token', STATUS.UNVERIFIED, 'GH_TOKEN is present; scope and reachability are unverified because the doctor never contacts GitHub')
      : check('github api token', 'github api token', STATUS.MISSING, 'GH_TOKEN is not set; CLI authentication was not checked'),
  ];
  return capability(worstStatus(checks), checks, 'githubReview');
}

function sonarDiagnostics(deps, credentials) {
  const tokenVariable = credentials.SONARQUBE_CLI_TOKEN ? 'SONARQUBE_CLI_TOKEN'
    : credentials.SONARQUBE_TOKEN ? 'SONARQUBE_TOKEN'
      : deps.files.sonarCredentialFile ? '.config/sonar/sonarqube.env' : null;
  const checks = [
    deps.files.sonarDiagnosticScript
      ? check('sonar repo command', 'repo Sonar diagnostic', STATUS.READY, 'run pnpm sonar:pr <iid>; it uses Node fetch and needs network access; no Sonar CLI is required')
      : check('sonar repo command', 'repo Sonar diagnostic', STATUS.MISSING, 'the repo command is unavailable; ordinary application development remains available'),
    tokenVariable
      ? check('sonarqube credential', 'sonarqube credential', STATUS.UNVERIFIED, `credential available from ${tokenVariable} (value never shown); it is only a fallback when anonymous reading is refused, and stays unverified until pnpm sonar:pr <iid> runs`)
      : check('sonarqube credential', 'sonarqube credential', STATUS.READY, 'not needed: results are public. SONARQUBE_CLI_TOKEN / SONARQUBE_TOKEN in the process environment or ignored Sonar credential file is an optional fallback'),
  ];
  return capability(worstStatus(checks), checks, 'sonarDiagnostics');
}

function configEditing(deps) {
  const checks = [
    deps.config.sibling.present
      ? check('config checkout', 'gymsas-config checkout', STATUS.READY, `sibling checkout present at ${deps.config.sibling.path}`)
      : check('config checkout', 'gymsas-config checkout', STATUS.MISSING, `no sibling gymsas-config directory next to ${deps.repoRoot}`),
    toolCheck('sops', 'sops', deps.tools.sops),
    toolCheck('age', 'age', deps.tools.age),
    deps.config.ageIdentity.present
      ? check('age identity', 'age identity', STATUS.UNVERIFIED, `identity available from ${deps.config.ageIdentity.source}; the doctor never decrypts, so key usability is unproven`)
      : check('age identity', 'age identity', STATUS.MISSING, 'no age identity in SOPS_AGE_KEY_FILE, SOPS_AGE_KEY or ~/.config/sops/age/keys.txt'),
  ];
  return capability(worstStatus(checks), checks, 'configEditing');
}

function gitCheckoutCheck(deps) {
  const git = deps.runtime.git;
  if (!git.present) return check('git', 'git', STATUS.MISSING, 'git is not on PATH');
  if (!git.isCheckout) return check('git', 'git', STATUS.MISSING, `git ${git.version ?? 'unknown'} found but ${deps.repoRoot} is not a git checkout`);
  const branch = git.branch ? ` on ${git.branch}` : '';
  return check('git', 'git', STATUS.READY, `git ${git.version ?? 'unknown'}${branch}, top level ${git.topLevel ?? deps.repoRoot}`);
}

function nodeCheck(deps) {
  const node = deps.runtime.node;
  if (!node.present) return check('node', 'node', STATUS.MISSING, 'node is not on PATH');
  const engine = deps.requirements.nodeEngine;
  const nvmrc = deps.requirements.nvmrc;
  const hint = nvmrc ? `, .nvmrc pins ${nvmrc}` : '';
  if (!engine) return check('node', 'node', STATUS.UNVERIFIED, `node ${node.version}; package.json engines.node could not be read`);
  const satisfied = versionSatisfies(node.version, engine);
  if (satisfied === null) return check('node', 'node', STATUS.UNVERIFIED, `node ${node.version} cannot be compared with engines.node ${engine}`);
  if (!satisfied) return check('node', 'node', STATUS.MISSING, `node ${node.version} does not satisfy engines.node ${engine}${hint}`);
  return check('node', 'node', STATUS.READY, `node ${node.version} satisfies engines.node ${engine}${hint}`);
}

function pnpmCheck(deps) {
  const pnpm = deps.runtime.pnpm;
  const pin = deps.requirements.pnpmPin;
  if (!pnpm.present) return check('pnpm', 'pnpm', STATUS.MISSING, 'pnpm is not on PATH; the repository declares a pinned packageManager');
  if (!pin) return check('pnpm', 'pnpm', STATUS.UNVERIFIED, `pnpm ${pnpm.version ?? 'unknown'}; package.json packageManager could not be read`);
  const satisfied = versionSatisfies(pnpm.version, pin);
  if (satisfied === null) return check('pnpm', 'pnpm', STATUS.UNVERIFIED, `pnpm ${pnpm.version} cannot be compared with the pinned ${pin}`);
  if (!satisfied) return check('pnpm', 'pnpm', STATUS.MISSING, `pnpm ${pnpm.version} does not match the pinned ${pin}`);
  return check('pnpm', 'pnpm', STATUS.READY, `pnpm ${pnpm.version} matches the pinned ${pin}`);
}

function pythonCheck(deps) {
  const python = deps.tools.python3;
  if (!python.present) return check('python', 'python3 + PyYAML', STATUS.MISSING, 'python3 is absent; scripts/ci/validate-customer-openapi.py needs it with PyYAML to validate all three tracked OpenAPI specs');
  const yaml = deps.pythonYaml;
  if (!yaml.present) return check('python', 'python3 + PyYAML', STATUS.MISSING, `python3 ${python.version ?? 'unknown'} without an importable yaml module; install the python3-yaml package`);
  if (!yaml.version) return check('python', 'python3 + PyYAML', STATUS.UNVERIFIED, `python3 ${python.version ?? 'unknown'} imports yaml but its version is unreadable`);
  return check('python', 'python3 + PyYAML', STATUS.READY, `python3 ${python.version ?? 'unknown'} with PyYAML ${yaml.version}`);
}

function repositoryCheck(deps) {
  const files = deps.files;
  if (!files.packageJson) return check('manifests', 'manifests', STATUS.MISSING, 'package.json is absent or unreadable');
  if (!files.lockfile) return check('manifests', 'manifests', STATUS.MISSING, 'pnpm-lock.yaml is absent; pnpm install --frozen-lockfile has nothing to verify');
  return check('manifests', 'manifests', STATUS.READY, 'package.json, pnpm-lock.yaml and pnpm-workspace.yaml readable');
}

function postgresCheck(deps) {
  const postgres = deps.postgres;
  const origin = postgres.override ? 'from GYMTRACK_TEST_PG_BIN' : 'default Debian/Ubuntu PostgreSQL 17 path';
  const absent = ['initdb', 'pg_ctl', 'psql'].filter(name => !postgres.binaries[name]);
  if (!postgres.exists) return check('postgres binaries', 'postgres 17 binaries', STATUS.MISSING, `${postgres.binDir} has no binaries ${origin}; scripts/db/test-isolated.sh needs initdb, pg_ctl and psql`);
  if (absent.length > 0) return check('postgres binaries', 'postgres 17 binaries', STATUS.MISSING, `${postgres.binDir} is missing ${absent.join(', ')} ${origin}`);
  return check('postgres binaries', 'postgres 17 binaries', STATUS.READY, `${postgres.binDir} provides initdb, pg_ctl and psql ${origin}`);
}

function tempDirectoryCheck(deps) {
  const location = deps.paths.tmpDir;
  if (!location.present) return check('temp directory', 'temp directory', STATUS.MISSING, `${location.path} is unusable; scripts/db/test-isolated.sh creates its cluster with mktemp -d`);
  if (!location.writable) return check('temp directory', 'temp directory', STATUS.UNVERIFIED, `${location.path} is not writable; the isolated cluster cannot be created`);
  return check('temp directory', 'temp directory', STATUS.READY, `${location.path} is readable and writable (access checks only, no file created)`);
}

function toolCheck(id, label, tool) {
  if (!tool?.present) return check(id, label, STATUS.MISSING, `${label} is not on PATH`);
  if (!tool.version) return check(id, label, STATUS.UNVERIFIED, `${label} is at ${tool.path ?? 'PATH'} but reported no version`);
  return check(id, label, STATUS.READY, tool.path ? `${label} ${tool.version} (${tool.path})` : `${label} ${tool.version}`);
}

function fileCheck(id, label, present, note) {
  if (!present) return check(id, label, STATUS.MISSING, note ? `${label} is unavailable; ${note}` : `${label} is missing`);
  return check(id, label, STATUS.READY, `${label} present`);
}

function pinCheck(id, label, pin, pattern, unavailable = STATUS.MISSING) {
  if (!pin) return check(id, label, unavailable, `${label} is unavailable because its version file is absent or empty`);
  if (pattern && !pattern.test(pin)) return check(id, label, STATUS.UNVERIFIED, `${label} value ${pin} is not a plain version`);
  return check(id, label, STATUS.READY, `${label} ${pin}`);
}

function check(id, label, status, detail) {
  return { id, label, status, detail };
}

function capability(status, checks, name) {
  const notes = NOTES[name] ?? {};
  return { status, checks, note: notes[status] ?? `${name} is ${LABELS[status]}` };
}

function worstStatus(checks) {
  const observed = SEVERITY.filter(candidate => checks.some(item => item.status === candidate));
  return observed.length === 0 ? STATUS.READY : observed[observed.length - 1];
}

function remoteStatus(tooling) {
  if (tooling.some(item => item.status === STATUS.MISSING)) return STATUS.MISSING;
  if (tooling.some(item => item.status === STATUS.UNVERIFIED)) return STATUS.UNVERIFIED;
  return STATUS.NOT_AUTHORIZED;
}

function credentialPresence(credentials) {
  return Object.fromEntries(Object.entries(credentials ?? {}).map(([name, value]) => [name, typeof value === 'string' && value.length > 0]));
}

function secretValues(credentials) {
  return Object.values(credentials ?? {}).filter(value => typeof value === 'string' && value.length > 3);
}

function redactReport(value, secrets, home) {
  if (typeof value === 'string') return redact(value, secrets, home);
  if (Array.isArray(value)) return value.map(item => redactReport(item, secrets, home));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactReport(item, secrets, home)]));
  }
  return value;
}

function redact(text, secrets, home) {
  let output = String(text ?? '');
  for (const secret of secrets) output = output.split(secret).join('***');
  output = output.replace(/(?<![a-z0-9+.-])([0-9+.-]*[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1***@');
  return home ? output.split(home).join('~') : output;
}

function pad(value, width) {
  return value.length >= width ? `${value} ` : value.padEnd(width);
}

function describeEnvFiles(files) {
  if (!files || files.length === 0) return 'none tracked by the doctor';
  return files.map(file => `${file.name} ${file.present ? `present (${file.kind})` : file.kind === 'broken-symlink' ? 'absent (broken symlink)' : 'absent'} (contents never read)`).join(', ');
}

function collectDeps() {
  const repoRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)));
  const env = process.env;
  const manifest = readJson(join(repoRoot, 'package.json'));
  return {
    homeDir: homedir(),
    env,
    platform: `${process.platform}/${process.arch}`,
    repoRoot,
    requirements: {
      nodeEngine: manifest?.engines?.node ?? null,
      packageManager: typeof manifest?.packageManager === 'string' ? manifest.packageManager : null,
      pnpmPin: pinnedPnpm(manifest),
      nvmrc: readPin(join(repoRoot, '.nvmrc')),
      supabaseCliPin: readPin(join(repoRoot, '.supabase-cli-version')),
    },
    runtime: {
      node: { present: true, version: process.version },
      pnpm: probeCommand('pnpm', ['--version'], env),
      git: probeGit(repoRoot, env),
    },
    tools: {
      bash: probeCommand('bash', ['--version'], env),
      curl: probeCommand('curl', ['--version'], env),
      jq: probeCommand('jq', ['--version'], env),
      python3: probeCommand('python3', ['--version'], env),
      sops: probeCommand('sops', ['--version'], env),
      age: probeCommand('age', ['--version'], env),
    },
    pythonYaml: probePyYaml(env),
    postgres: probePostgres(env),
    paths: { tmpDir: probeDirectory(tmpdir()) },
    files: probeFiles(repoRoot),
    devSettings: describeMachine(env),
    localEnvFiles: localEnvironmentFilePresence(repoRoot),
    credentials: {
      ...Object.fromEntries(CREDENTIAL_NAMES.map(name => [name, env[name] ?? null])),
      ...(hasSonarCredential(join(repoRoot, '.config/sonar/sonarqube.env')) ? { SONARQUBE_CLI_TOKEN: 'present' } : {}),
    },
    config: probeConfig(repoRoot, env),
  };
}

export function localEnvironmentFilePresence(repoRoot) {
  return ['apps/api/.env', 'apps/web/.env.local'].map(name => {
    const path = join(repoRoot, name);
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (entry?.isSymbolicLink()) {
      try {
        realpathSync(path);
      } catch {
        return { name, present: false, kind: 'broken-symlink' };
      }
    }
    const kind = entry?.isSymbolicLink() ? 'symlink' : entry?.isFile() ? 'file' : entry ? 'other' : 'missing';
    return { name, present: Boolean(entry), kind };
  });
}

function pinnedPnpm(manifest) {
  const manager = typeof manifest?.packageManager === 'string' ? manifest.packageManager : '';
  return manager.startsWith('pnpm@') ? manager.slice('pnpm@'.length) : null;
}

function readPin(path) {
  const text = readText(path);
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed === '' ? null : trimmed;
}

function readText(path) {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function readJson(path) {
  const text = readText(path);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isFile(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function isDirectory(path) {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function isExecutable(path) {
  try {
    accessSync(path, constants.X_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function probeDirectory(path) {
  let present = false;
  try {
    accessSync(path, constants.R_OK | constants.X_OK);
    present = true;
  } catch {
    present = false;
  }
  let writable = false;
  try {
    accessSync(path, constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  return { path, present, writable };
}

export function findOnPath(name, env, platform = process.platform) {
  const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH');
  const extensions = platform === 'win32' ? ['', '.exe', '.com'] : [''];
  for (const directory of (env[pathKey] ?? '').split(delimiter).filter(isAbsolute)) {
    for (const extension of extensions) {
      const candidate = join(directory, `${name}${extension}`);
      if (isExecutable(candidate)) return candidate;
    }
  }
  return null;
}

function probeCommand(name, versionArgs, env) {
  if (name === 'pnpm') {
    const pathKey = Object.keys(env).find(key => key.toUpperCase() === 'PATH');
    const candidates = [env.npm_execpath, ...(env[pathKey] ?? '').split(delimiter).filter(Boolean).map(directory => join(directory, 'node_modules/pnpm/bin/pnpm.cjs'))];
    const path = candidates.find(candidate => typeof candidate === 'string' && isAbsolute(candidate) && /pnpm\.(?:c?js)$/.test(candidate) && isFile(candidate));
    if (path) {
      const result = spawnSync(process.execPath, [path, ...versionArgs], { encoding: 'utf8', timeout: 15000, env });
      return { present: result.status === 0, version: extractVersion(firstLine(result.stdout ?? '')), path };
    }
  }
  if (name === 'bash' && process.platform === 'win32') {
    try {
      const path = bashPath(process.platform, env);
      const result = spawnSync(path, versionArgs, { encoding: 'utf8', timeout: 15000, env });
      return { present: result.status === 0, version: extractVersion(firstLine(result.stdout ?? '')), path };
    } catch {
      return { present: false, version: null, path: null };
    }
  }
  const path = findOnPath(name, env);
  if (!path) return { present: false, version: null, path: null };
  const result = spawnSync(path, versionArgs, { encoding: 'utf8', timeout: 15000, env });
  const output = firstLine(`${result.stdout ?? ''}${result.stderr ?? ''}`);
  return { present: result.status === 0, version: extractVersion(output), path };
}

function probePyYaml(env) {
  const path = findOnPath('python3', env);
  if (!path) return { present: false, version: null };
  const result = spawnSync(path, ['-c', 'import yaml; print(yaml.__version__)'], { encoding: 'utf8', timeout: 15000, env });
  const printed = (result.stdout ?? '').trim();
  if (result.status !== 0) return { present: false, version: null };
  return { present: true, version: /^\d/.test(printed) ? printed : null };
}

function probeGit(repoRoot, env) {
  const tool = probeCommand('git', ['--version'], env);
  if (!tool.present) return { present: false, version: null, path: null, isCheckout: false, topLevel: null, branch: null };
  const topLevel = gitOutput(tool.path, repoRoot, ['rev-parse', '--show-toplevel'], env);
  const branch = gitOutput(tool.path, repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD'], env);
  const inside = topLevel !== null && resolve(topLevel) === resolve(repoRoot);
  return {
    present: true,
    version: tool.version,
    path: tool.path,
    isCheckout: inside,
    topLevel: inside ? topLevel : null,
    branch: inside ? branch : null,
  };
}

function gitOutput(gitPath, repoRoot, args, env) {
  const result = spawnSync(gitPath, ['-C', repoRoot, ...args], { encoding: 'utf8', timeout: 15000, env });
  if (result.status !== 0) return null;
  const value = (result.stdout ?? '').trim();
  return value === '' ? null : value;
}

function probePostgres(env) {
  const override = typeof env.GYMTRACK_TEST_PG_BIN === 'string' && env.GYMTRACK_TEST_PG_BIN.trim() !== '';
  const binDirectory = override ? env.GYMTRACK_TEST_PG_BIN.trim() : process.platform === 'win32'
    ? join(env.ProgramFiles ?? 'C:\\Program Files', 'PostgreSQL', '17', 'bin')
    : '/usr/lib/postgresql/17/bin';
  const extension = process.platform === 'win32' ? '.exe' : '';
  return {
    binDir: binDirectory,
    override,
    exists: isDirectory(binDirectory),
    binaries: {
      initdb: isExecutable(join(binDirectory, `initdb${extension}`)),
      pg_ctl: isExecutable(join(binDirectory, `pg_ctl${extension}`)),
      psql: isExecutable(join(binDirectory, `psql${extension}`)),
    },
  };
}

function probeConfig(repoRoot, env) {
  const keyFile = typeof env.SOPS_AGE_KEY_FILE === 'string' && env.SOPS_AGE_KEY_FILE.trim() !== '' ? env.SOPS_AGE_KEY_FILE.trim() : null;
  const source = env.SOPS_AGE_KEY
    ? 'SOPS_AGE_KEY'
    : keyFile ? 'SOPS_AGE_KEY_FILE' : '~/.config/sops/age/keys.txt';
  const identityPresent = Boolean(env.SOPS_AGE_KEY) || Boolean(keyFile) || isFile(join(homedir(), '.config/sops/age/keys.txt'));
  return {
    sibling: { path: join(dirname(repoRoot), 'gymsas-config'), present: isDirectory(join(dirname(repoRoot), 'gymsas-config')) },
    ageIdentity: { present: identityPresent, source },
  };
}

function chromiumPresent(repoRoot) {
  try {
    const require = createRequire(join(repoRoot, 'package.json'));
    return isExecutable(require('@playwright/test').chromium.executablePath());
  } catch {
    return false;
  }
}

export function invalidWebEnvLinks(repoRoot) {
  const web = join(repoRoot, 'apps/web');
  if (!isDirectory(web)) return [];
  const root = realpathSync(repoRoot);
  return readdirSync(web, { withFileTypes: true })
    .filter(entry => entry.isSymbolicLink() && /^\.env(?:\..+)?$/.test(entry.name))
    .map(entry => `apps/web/${entry.name}`)
    .filter(path => {
      try {
        const target = realpathSync(join(repoRoot, path));
        const destination = relative(root, target);
        return isAbsolute(destination) || destination === '..' || destination.startsWith(`..${sep}`) || !statSync(target).isFile();
      } catch {
        return true;
      }
    }).sort();
}

function probeFiles(repoRoot) {
  return {
    packageJson: isFile(join(repoRoot, 'package.json')),
    lockfile: isFile(join(repoRoot, 'pnpm-lock.yaml')),
    apiNodeModules: isDirectory(join(repoRoot, 'apps/api/node_modules')),
    webNodeModules: isDirectory(join(repoRoot, 'apps/web/node_modules')),
    chromium: chromiumPresent(repoRoot),
    invalidWebEnvLinks: invalidWebEnvLinks(repoRoot),
    isolatedTestScript: isExecutable(join(repoRoot, 'scripts/db/test-isolated.sh')),
    supabaseWrapper: isExecutable(join(repoRoot, 'scripts/db/supabase.sh')),
    migrationRunner: isFile(join(repoRoot, 'scripts/db/run-cli.mjs')),
    sonarDiagnosticScript: isFile(join(repoRoot, 'scripts/ci/sonar-pr-status.mjs')),
    sonarCredentialFile: hasSonarCredential(join(repoRoot, '.config/sonar/sonarqube.env')),
  };
}

function hasSonarCredential(path) {
  try {
    return readFileSync(path, 'utf8').split(/\r?\n/).some(line => /^\s*(?:export\s+)?(?:SONARQUBE_CLI_TOKEN|SONARQUBE_TOKEN)\s*=\s*\S/.test(line));
  } catch { return false; }
}

function firstLine(text) {
  const line = String(text).split('\n').map(part => part.trim()).find(part => part !== '');
  return line ?? null;
}

function extractVersion(text) {
  if (!text) return null;
  const match = /(?<!\d)\d+\.\d+(?:\.\d+)?/.exec(text);
  return match ? match[0] : null;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = run(process.argv.slice(2));
}
