import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, readlinkSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { assertJourneyCleanup, assertJourneySelection, completeJourney, failedJourneyExit, parseBalancedShardRequest, planBalancedShard, summarize } from './journey-results.mjs';
import { pnpmPath } from './pnpm-path.mjs';
import { journeyEnvironment } from './journey-environment.mjs';
import { buildInputs, prepareBuild } from './build-provenance.mjs';
import { runLocalGit } from '../dev/local-git.mjs';
import { startJourneyTemplate } from '../../tests/e2e/member-permissions/local-harness.ts';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
function option(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  if (!args[index + 1] || args[index + 1].startsWith('--')) throw new Error(`Missing value for ${name}`);
  return args.splice(index, 2)[1];
}
function flag(name) {
  const index = args.indexOf(name);
  if (index < 0) return false;
  args.splice(index, 1);
  return true;
}
if (args.some(arg => /^--(?:list|reporter)(?:=|$)/.test(arg))) throw new Error('The journey runner manages Playwright listing and reporters.');

const appRoot = resolve(option('--app-root', root));
const output = resolve(option('--output', process.env.E2E_ARTIFACT_ROOT || join(root, '.cache/journeys', new Date().toISOString().replaceAll(':', '-'))));
const record = flag('--record');
const proofPreflight = flag('--proof-preflight');
const ephemeralPorts = flag('--ephemeral-ports') || process.env.GYMTRACK_E2E_EPHEMERAL_PORTS === '1';
const reuse = flag('--reuse-build');
const parallelBuilds = flag('--parallel-builds');
const rebuild = flag('--rebuild');
if (reuse && rebuild) throw new Error('--reuse-build and --rebuild are mutually exclusive');
const selectedFiles = [];
while (args.includes('--selected-file')) selectedFiles.push(resolve(root, option('--selected-file')));
const pnpm = pnpmPath();
if (!/^v24\.24\./.test(process.version)) throw new Error('Use Node 24.24.x.');
function readEntryBytes(path) {
  try { return readlinkSync(path, { encoding: 'buffer' }); }
  catch (error) { if (error.code !== 'EINVAL') throw error; }
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return readFileSync(fd); } finally { closeSync(fd); }
}
function sourceIdentity(directory) {
  const git = (...values) => {
    const result = runLocalGit(values, { cwd: directory, maxBuffer: 32 * 1024 * 1024 });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(result.stderr?.toString().trim() || 'Git unavailable or terminated.');
    return result.stdout;
  };
  const paths = ['--', '.', ':(exclude,glob)**/.env*'];
  const untracked = git('ls-files', '--others', '--exclude-standard', '-z', ...paths).toString().split('\0').filter(Boolean);
  return {
    sha: git('rev-parse', 'HEAD').toString().trim(),
    diffHash: createHash('sha256').update(git('diff', 'HEAD', '--binary', ...paths)).digest('hex'),
    untracked,
    untrackedHash: createHash('sha256').update(Buffer.concat(untracked.flatMap(path => {
      const bytes = readEntryBytes(join(directory, path));
      return [Buffer.from(JSON.stringify([path, bytes.length])), bytes];
    }))).digest('hex'),
  };
}
const source = sourceIdentity(appRoot);
if (source.untracked.some(path => /^(apps\/|supabase\/|packages\/)/.test(path))) throw new Error('Track application/schema additions before building so source identity includes them.');
const publicConfig = { NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:5599', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'local-fixture-publishable-key', NEXT_PUBLIC_API_URL: 'http://127.0.0.1:5601' };
const provenanceEnv = { ...journeyEnvironment(process.env), ...publicConfig };
for (const name of Object.keys(provenanceEnv)) if (name.toLowerCase() === 'circle_sha1') delete provenanceEnv[name];
const buildSpawnEnv = {
  ...provenanceEnv,
  NEXT_PUBLIC_SENTRY_ENABLED: 'false',
  NEXT_PUBLIC_SENTRY_DSN: '',
  NEXT_PUBLIC_TELEMETRY_ALLOWED: 'false',
  NEXT_PUBLIC_TELEMETRY_ENVIRONMENT: 'disabled',
  NEXT_PUBLIC_TELEMETRY_RELEASE: '',
  VERCEL: '',
  VERCEL_ENV: '',
  VERCEL_GIT_COMMIT_REF: '',
  VERCEL_GIT_COMMIT_SHA: '',
  GYMTRACK_WEB_TELEMETRY_PRODUCTION: 'false',
  SENTRY_AUTH_TOKEN: '',
  SENTRY_ORG: '',
  SENTRY_PROJECT: '',
};
const env = { ...journeyEnvironment(process.env), ...(process.env.GYMTRACK_PERF_JOURNEY === "1" ? { GYMTRACK_PERF_JOURNEY: "1" } : {}), ...publicConfig, E2E_ENVIRONMENT: 'isolated', E2E_START_SERVERS: '0', E2E_WEB_BASE_URL: 'http://127.0.0.1:5600', E2E_API_BASE_URL: 'http://127.0.0.1:5601', E2E_ARTIFACT_ROOT: output, GYMTRACK_E2E_APP_ROOT: appRoot, GYMTRACK_E2E_EVIDENCE: record ? 'record' : 'off' };
mkdirSync(output, { recursive: true });
if (existsSync(join(output, 'manifest.json'))) throw new Error('Use a new output directory for each run.');
const manifest = { startedAt: new Date().toISOString(), source, appRoot, testRoot: root, node: process.version, pnpm: '11.15.0', platform: process.platform, args, record, ephemeralPorts, exitCode: null, summary: null, phases: [], cleanup: 'pending', failureCause: 'unclassified; inspect report and server logs' };
manifest.testSource = appRoot === root ? source : sourceIdentity(root);
const save = () => writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2));
save();
const activeChildren = new Set();
async function run(values, cwd, logName, commandEnv = env) {
  return new Promise((done, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, [pnpm, ...values], { cwd, env: commandEnv, stdio: ['inherit', 'pipe', 'pipe'] });
    activeChildren.add(child);
    let log = '';
    const receive = (data, stream) => {
      stream.write(data);
      log = (log + data.toString()).slice(-1024 * 1024);
    };
    child.stdout.on('data', data => receive(data, process.stdout));
    child.stderr.on('data', data => receive(data, process.stderr));
    child.once('error', error => {
      activeChildren.delete(child);
      reject(error);
    });
    child.once('close', (code, signal) => {
      activeChildren.delete(child);
      if (interruptedSignal) {
        reject(new Error(`Journey runner interrupted by ${interruptedSignal}.`));
        return;
      }
      try {
        const exitCode = code ?? (signal === 'SIGTERM' ? 143 : signal === 'SIGINT' ? 130 : 1);
        manifest.phases.push({ command: values, durationMs: performance.now() - started, exitCode });
        save();
        writeFileSync(join(output, logName), log);
        done(exitCode);
      } catch (error) {
        reject(error);
      }
    });
  });
}
let template;
let templatePromise;
let templateStarted = false;
let templateStopPromise;
let interruptedSignal = null;
function stopTemplateOnce() {
  if (!templateStopPromise) {
    templateStopPromise = (async () => {
      if (!template && templatePromise) {
        try {
          template = await templatePromise;
        } catch {
          return;
        }
      }
      await template?.stop();
    })();
  }
  return templateStopPromise;
}
async function stopActiveChildren(signal) {
  const children = [...activeChildren];
  if (children.length === 0) return;
  await Promise.allSettled(children.map(child => new Promise(done => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      done();
    }, 5000);
    child.once('close', () => {
      clearTimeout(timer);
      done();
    });
    try { child.kill(signal); } catch {
      clearTimeout(timer);
      done();
    }
  })));
}
const onSignal = signal => {
  if (interruptedSignal) return;
  interruptedSignal = signal;
  const code = signal === 'SIGTERM' ? 143 : 130;
  manifest.exitCode = code;
  manifest.error = `Journey runner interrupted by ${signal}.`;
  void (async () => {
    await stopActiveChildren(signal);
    try {
      await stopTemplateOnce();
      manifest.cleanup = templateStarted ? 'interrupted' : 'no resources started';
    } catch (error) {
      manifest.cleanup = 'failed';
      manifest.cleanupError = error instanceof Error ? error.message : String(error);
    }
    manifest.finishedAt = new Date().toISOString();
    try { save(); } catch {}
    process.exit(code);
  })();
};
process.on('SIGTERM', onSignal);
process.on('SIGINT', onSignal);
try {
  const project = args.some(arg => arg === '--project' || arg.startsWith('--project=')) ? [] : ['--project=chromium-member-permissions'];
  const balancedShard = parseBalancedShardRequest(args, selectedFiles);
  const listArgs = balancedShard ? balancedShard.remainingArgs : args;
  const playwrightList = ['exec', 'playwright', 'test', '--config', join(root, 'playwright.config.ts'), ...project, ...listArgs];
  const selectionPath = join(output, 'selection.json');
  const selectionExit = await run([...playwrightList, '--list', '--reporter=json'], root, 'selection.log', { ...env, PLAYWRIGHT_JSON_OUTPUT_FILE: selectionPath });
  if (selectionExit) {
    manifest.exitCode = selectionExit;
    throw new Error(`Playwright selection failed (${selectionExit}); see selection.log.`);
  }
  const selection = JSON.parse(readFileSync(selectionPath, 'utf8'));
  const listed = summarize(selection);
  const runnable = listed.tests.filter(test => (test.expectedStatus ?? 'passed') === 'passed');
  if (listed.errors.length || !runnable.length) throw new Error('Playwright selection did not discover runnable cases.');
  if (proofPreflight && (runnable.length !== 1 || listed.tests.length !== 1)) throw new Error('Regression proof requires exactly one runnable Playwright case.');
  let playwright = ['exec', 'playwright', 'test', '--config', join(root, 'playwright.config.ts'), ...project, ...args];
  if (balancedShard) {
    const plan = planBalancedShard(runnable, balancedShard.index, balancedShard.total);
    if (!plan.files.length) throw new Error(`Balanced shard ${balancedShard.index}/${balancedShard.total} selected no files.`);
    manifest.shard = { index: balancedShard.index, total: balancedShard.total, files: plan.files };
    playwright = ['exec', 'playwright', 'test', '--config', join(root, 'playwright.config.ts'), ...project, ...balancedShard.remainingArgs, ...plan.patterns];
  }
  const selected = new Set(runnable.map(test => resolve(selection.config.rootDir, test.file)));
  const missing = selectedFiles.filter(file => !selected.has(file));
  if (missing.length) throw new Error(`No runnable Playwright cases discovered in selected file(s): ${missing.join(', ')}`);
  const pgBin = process.env.GYMTRACK_TEST_PG_BIN || (process.platform === 'win32' ? join(process.env.ProgramFiles || 'C:\\Program Files', 'PostgreSQL/17/bin') : '/usr/lib/postgresql/17/bin');
  if (!isAbsolute(pgBin)) throw new Error('Set GYMTRACK_TEST_PG_BIN to an absolute PostgreSQL 17 bin directory.');
  for (const name of ['initdb', 'pg_ctl', 'psql']) {
    if (!existsSync(join(pgBin, name + (process.platform === 'win32' ? '.exe' : '')))) throw new Error(`Missing PostgreSQL program: ${name}. Set GYMTRACK_TEST_PG_BIN.`);
  }
  if (!/\b17\./.test(execFileSync(join(pgBin, 'pg_ctl' + (process.platform === 'win32' ? '.exe' : '')), ['--version'], { encoding: 'utf8' }))) throw new Error('PostgreSQL 17 is required.');
  if (!existsSync(chromium.executablePath())) throw new Error('Install Chromium with pnpm exec playwright install chromium.');
  async function allocateFreePorts(count) {
    const servers = [];
    try {
      const ports = [];
      for (let i = 0; i < count; i += 1) {
        const server = createServer();
        servers.push(server);
        await new Promise((done, reject) => {
          server.once('error', reject);
          server.listen(0, '127.0.0.1', done);
        });
        ports.push(server.address().port);
      }
      return ports;
    } finally {
      await Promise.all(servers.map(server => new Promise(done => server.close(() => done()))));
    }
  }
  let ports = { auth: 5599, web: 5600, api: 5601 };
  if (ephemeralPorts) {
    const [auth, web, api] = await allocateFreePorts(3);
    ports = { auth, web, api };
  } else {
    for (const port of [ports.auth, ports.web, ports.api]) {
      await new Promise((done, reject) => {
        const server = createServer();
        server.once('error', () => reject(new Error(`Port ${port} is occupied; do not stop an unknown listener.`)));
        server.listen(port, () => server.close(error => error ? reject(error) : done()));
      });
    }
  }
  manifest.ports = ports;
  if (proofPreflight) {
    for (const target of ['api', 'web']) buildInputs(appRoot, provenanceEnv, target);
    const dependencies = await run(['--config.verifyDepsBeforeRun=error', 'exec', 'node', '-e', ''], appRoot, 'dependencies.log', { ...provenanceEnv, pnpm_config_verify_deps_before_run: 'error' });
    if (dependencies !== 0) throw new Error('Head dependency preflight failed; see dependencies.log.');
    manifest.exitCode = 0;
  } else {
    const started = performance.now();
    try {
      await prepareBuild(appRoot, provenanceEnv, reuse ? 'reuse' : rebuild ? 'rebuild' : 'auto', async target => {
        const code = await run([`build:${target}`], appRoot, `build-${target}.log`, buildSpawnEnv);
        if (code !== 0) {
          manifest.exitCode = code;
          throw new Error(`${target} build failed (${code})`);
        }
      }, {
        parallel: parallelBuilds,
        planned: preparation => {
          manifest.build = {
            ...preparation,
            action: Object.values(preparation).every(item => item.action === 'reuse') ? 'reuse' : 'build',
          };
          for (const [target, { action, reason }] of Object.entries(preparation)) {
            console.log(`${action === 'reuse' ? 'SKIP' : 'RUN'} ${target} build: ${reason}`);
          }
          save();
        },
      });
    } finally {
      manifest.buildDurationMs = performance.now() - started;
    }
    manifest.buildId = readFileSync(join(appRoot, 'apps/web/.next/BUILD_ID'), 'utf8').trim();
    templateStarted = true;
    const templateStart = performance.now();
    templatePromise = startJourneyTemplate(appRoot, output);
    template = await templatePromise;
    if (interruptedSignal) throw new Error(`Journey runner interrupted by ${interruptedSignal}.`);
    manifest.phases.push({ command: ['prepare browser database template'], durationMs: performance.now() - templateStart, exitCode: 0 });
    const runtimeOriginEnv = {
      GYMTRACK_E2E_AUTH_PORT: String(ports.auth),
      GYMTRACK_E2E_WEB_PORT: String(ports.web),
      GYMTRACK_E2E_API_PORT: String(ports.api),
      GYMTRACK_API_URL: `http://127.0.0.1:${ports.api}`,
      GYMTRACK_SUPABASE_URL: `http://127.0.0.1:${ports.auth}`,
      E2E_WEB_BASE_URL: `http://127.0.0.1:${ports.web}`,
      E2E_API_BASE_URL: `http://127.0.0.1:${ports.api}`,
    };
    const workerEnv = { ...env, ...runtimeOriginEnv, ...journeyEnvironment({}, template.port) };
    const playwrightExitCode = await run(playwright, root, 'runner.log', workerEnv);
    manifest.exitCode = playwrightExitCode;
    const reportPath = join(output, 'test-results/results.json');
    if (existsSync(reportPath)) {
      const report = JSON.parse(readFileSync(reportPath, 'utf8'));
      manifest.summary = summarize(report);
      assertJourneySelection(report, selectedFiles);
    }
    const inventoryPath = join(output, 'inventory.json');
    manifest.discovered = existsSync(inventoryPath) ? JSON.parse(readFileSync(inventoryPath, 'utf8')).length : 0;
    if (!completeJourney(manifest.summary, manifest.discovered) && playwrightExitCode === 0) manifest.exitCode = 1;
  }
} catch (error) {
  manifest.exitCode = failedJourneyExit(manifest.exitCode);
  manifest.error = error.message;
  console.error(error.message);
} finally {
  process.off('SIGTERM', onSignal);
  process.off('SIGINT', onSignal);
  if (!interruptedSignal) {
    try {
      await stopTemplateOnce();
      if (templateStarted) {
        manifest.resources = assertJourneyCleanup(readFileSync(join(output, 'lifecycle.jsonl'), 'utf8'), {
          runnerPid: process.pid,
          requireWorker: (manifest.summary?.selected ?? 0) > 0,
        });
        manifest.cleanup = 'passed';
      } else {
        manifest.cleanup = 'no resources started';
      }
    } catch (error) {
      manifest.cleanup = 'failed';
      manifest.cleanupError = error.message;
      manifest.exitCode = failedJourneyExit(manifest.exitCode);
      console.error(error.message);
    }
    manifest.finishedAt = new Date().toISOString();
    const videos = [];
    function collect(directory) {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name);
        if (entry.isDirectory()) collect(path);
        else if (entry.name.endsWith('.webm')) videos.push(path);
      }
    }
    if (existsSync(join(output, 'test-results'))) collect(join(output, 'test-results'));
    manifest.videos = videos;
    writeFileSync(join(output, 'recordings.md'), `# Playwright recordings\n\n${videos.length} page recordings. Raw synthetic data; local review only.\n\n${videos.map(path => `- [${path.slice(output.length + 1)}](<${path.replaceAll('\\', '/')}> )`).join('\n')}\n`);
    save();
    console.log(`Journey evidence: ${output}`);
    process.exitCode = manifest.exitCode ?? 1;
  }
}
