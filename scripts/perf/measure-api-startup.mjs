import { spawn } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    entry: { type: 'string', default: 'apps/api/dist/bundle/main.mjs' },
    runs: { type: 'string', default: '15' },
  },
});
const runs = Number(values.runs);
if (!Number.isInteger(runs) || runs < 1 || runs > 100) throw new Error('--runs must be between 1 and 100');
const root = realpathSync(fileURLToPath(new URL('../..', import.meta.url)));
const bundledEntry = join(root, 'apps/api/dist/bundle/main.mjs');
const unbundledEntry = join(root, 'apps/api/dist/main.js');
const requestedEntry = resolve(values.entry);
const entry = requestedEntry === bundledEntry ? bundledEntry
  : requestedEntry === unbundledEntry ? unbundledEntry
  : null;
if (!entry) throw new Error('--entry must select the bundled or unbundled API build');
if (realpathSync(entry) !== entry || !statSync(entry).isFile()) {
  throw new Error('--entry must be a regular API build file under apps/api/dist');
}

function unusedPort() {
  return new Promise((done, fail) => {
    const server = createServer().once('error', fail).listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

async function startOnce() {
  const port = await unusedPort();
  const startedAt = performance.now();
  const child = spawn(process.execPath, ['--', entry], {
    env: {
      PORT: String(port),
      DATABASE_URL: 'postgresql://gymtrack_runtime@127.0.0.1:1/startup',
      SUPABASE_URL: 'http://127.0.0.1:1',
    },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const exited = new Promise((done) => child.once('exit', done));
  try {
    while (child.exitCode === null) {
      const response = await fetch(`http://127.0.0.1:${port}/health`).catch(() => null);
      if (response?.ok) return performance.now() - startedAt;
      if (performance.now() - startedAt > 30_000) break;
      await delay(5);
    }
    throw new Error(`The API did not answer /health (exit code ${child.exitCode})`);
  } finally {
    child.kill('SIGKILL');
    await exited;
  }
}

await startOnce();
const samples = [];
for (let run = 0; run < runs; run += 1) samples.push(await startOnce());
samples.sort((left, right) => left - right);
const at = (quantile) => Math.round(samples[Math.max(0, Math.ceil(quantile * samples.length) - 1)]);
console.log(JSON.stringify({ entry: values.entry, node: process.version, runs, p50_ms: at(0.5), p95_ms: at(0.95), min_ms: at(0), max_ms: at(1) }));
