import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { completeJourney, failedJourneyExit, summarize } from './journey-results.mjs';
import { pnpmPath } from './pnpm-path.mjs';
import { journeyEnvironment } from './journey-environment.mjs';
import { assertBuildOutputs, buildOutputs } from './build-provenance.mjs';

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
const appRoot = resolve(option('--app-root', root));
const output = resolve(option('--output', process.env.E2E_ARTIFACT_ROOT || join(root, '.cache/journeys', new Date().toISOString().replaceAll(':', '-'))));
const record = flag('--record');
const reuse = flag('--reuse-build');
const pnpm = pnpmPath();
if (process.version !== 'v24.18.0') throw new Error('Use Node 24.18.0.');
const pgBin = process.env.GYMTRACK_TEST_PG_BIN || (process.platform === 'win32' ? join(process.env.ProgramFiles || 'C:\\Program Files', 'PostgreSQL/17/bin') : '/usr/lib/postgresql/17/bin');
for (const name of ['initdb', 'pg_ctl', 'psql']) {
  if (!existsSync(join(pgBin, name + (process.platform === 'win32' ? '.exe' : '')))) throw new Error(`Missing PostgreSQL program: ${name}. Set GYMTRACK_TEST_PG_BIN.`);
}
if (!/\b17\./.test(execFileSync(join(pgBin, 'pg_ctl' + (process.platform === 'win32' ? '.exe' : '')), ['--version'], { encoding: 'utf8' }))) throw new Error('PostgreSQL 17 is required.');
if (!existsSync(chromium.executablePath())) throw new Error('Install Chromium with pnpm exec playwright install chromium.');
for (const port of [5599, 5600, 5601]) {
  await new Promise((done, reject) => {
    const server = createServer();
    server.once('error', () => reject(new Error(`Port ${port} is occupied; do not stop an unknown listener.`)));
    server.listen(port, () => server.close(error => error ? reject(error) : done()));
  });
}
const git = (...values) => execFileSync('git', ['-C', appRoot, ...values], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
const source = { sha: git('rev-parse', 'HEAD').trim(), diffHash: createHash('sha256').update(git('diff', 'HEAD', '--binary')).digest('hex'), untracked: git('ls-files', '--others', '--exclude-standard').trim().split('\n').filter(Boolean) };
source.untrackedHash = createHash('sha256').update(Buffer.concat(source.untracked.flatMap(path => [Buffer.from(path), readFileSync(join(appRoot, path))]))).digest('hex');
if (source.untracked.some(path => /^(apps\/|supabase\/|packages\/)/.test(path))) throw new Error('Track application/schema additions before building so source identity includes them.');
const publicConfig = { NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:5599', NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'local-fixture-publishable-key', NEXT_PUBLIC_API_URL: 'http://127.0.0.1:5601' };
const buildDiff = git('diff', 'HEAD', '--binary', '--', 'apps', 'packages', 'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'tsconfig.json');
const identity = createHash('sha256').update(JSON.stringify({ sha: source.sha, buildDiff, publicConfig, node: process.version })).digest('hex');
const stampPath = join(appRoot, '.cache/journeys-build.json');
const env = { ...journeyEnvironment(process.env), ...publicConfig, E2E_ENVIRONMENT: 'isolated', E2E_START_SERVERS: '0', E2E_WEB_BASE_URL: 'http://127.0.0.1:5600', E2E_API_BASE_URL: 'http://127.0.0.1:5601', E2E_ARTIFACT_ROOT: output, GYMTRACK_E2E_APP_ROOT: appRoot, GYMTRACK_E2E_EVIDENCE: record ? 'record' : 'off' };
mkdirSync(output, { recursive: true });
if (existsSync(join(output, 'manifest.json'))) throw new Error('Use a new output directory for each run.');
const manifest = { startedAt: new Date().toISOString(), source, identity, appRoot, testRoot: root, node: process.version, pnpm: '11.15.0', platform: process.platform, args, record, exitCode: null, summary: null, phases: [], cleanup: 'unverified; inspect lifecycle.jsonl', failureCause: 'unclassified; inspect report and server logs' };
manifest.testSource = {
  sha: execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim(),
  diffHash: createHash('sha256').update(execFileSync('git', ['-C', root, 'diff', 'HEAD', '--binary'], { maxBuffer: 32 * 1024 * 1024 })).digest('hex'),
  untrackedHash: createHash('sha256').update(Buffer.concat(execFileSync('git', ['-C', root, 'ls-files', '--others', '--exclude-standard'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).flatMap(path => [Buffer.from(path), readFileSync(join(root, path))]))).digest('hex'),
};
const save = () => writeFileSync(join(output, 'manifest.json'), JSON.stringify(manifest, null, 2));
save();
async function run(values, cwd, logName) {
  return new Promise((done, reject) => {
    const started = performance.now();
    const child = spawn(process.execPath, [pnpm, ...values], { cwd, env, stdio: ['inherit', 'pipe', 'pipe'] });
    let log = '';
    const receive = (data, stream) => {
      stream.write(data);
      log = (log + data.toString()).slice(-1024 * 1024);
    };
    child.stdout.on('data', data => receive(data, process.stdout));
    child.stderr.on('data', data => receive(data, process.stderr));
    child.once('error', reject);
    child.once('close', code => {
      manifest.phases.push({ command: values, durationMs: performance.now() - started, exitCode: code ?? 1 });
      save();
      writeFileSync(join(output, logName), log);
      done(code ?? 1);
    });
  });
}
try {
  if (reuse) {
    const stamp = existsSync(stampPath) ? JSON.parse(readFileSync(stampPath, 'utf8')) : undefined;
    const buildIdPath = join(appRoot, 'apps/web/.next/BUILD_ID');
    if (stamp?.identity !== identity || !existsSync(buildIdPath) || stamp.buildId !== readFileSync(buildIdPath, 'utf8').trim() || !existsSync(join(appRoot, 'apps/api/dist/main.js'))) throw new Error('Build provenance changed or missing; rerun without --reuse-build.');
    assertBuildOutputs(appRoot, stamp.outputs);
  } else {
    for (const target of ['api', 'web']) {
      const code = await run([`build:${target}`], appRoot, `build-${target}.log`);
      if (code !== 0) { manifest.exitCode = code; throw new Error(`${target} build failed (${code})`); }
    }
    mkdirSync(dirname(stampPath), { recursive: true });
    writeFileSync(stampPath, JSON.stringify({ identity, buildId: readFileSync(join(appRoot, 'apps/web/.next/BUILD_ID'), 'utf8').trim(), outputs: buildOutputs(appRoot) }));
  }
  manifest.buildId = readFileSync(join(appRoot, 'apps/web/.next/BUILD_ID'), 'utf8').trim();
  const project = args.some(arg => arg === '--project' || arg.startsWith('--project=')) ? [] : ['--project=chromium-member-permissions'];
  manifest.exitCode = await run(['exec', 'playwright', 'test', '--config', join(root, 'playwright.config.ts'), ...project, ...args], root, 'runner.log');
  const reportPath = join(output, 'test-results/results.json');
  if (existsSync(reportPath)) manifest.summary = summarize(JSON.parse(readFileSync(reportPath, 'utf8')));
  const inventoryPath = join(output, 'inventory.json');
  manifest.discovered = existsSync(inventoryPath) ? JSON.parse(readFileSync(inventoryPath, 'utf8')).length : 0;
  if (!completeJourney(manifest.summary, manifest.discovered) && manifest.exitCode === 0) manifest.exitCode = 1;
} catch (error) {
  manifest.exitCode = failedJourneyExit(manifest.exitCode);
  manifest.error = error.message;
  console.error(error.message);
} finally {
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
