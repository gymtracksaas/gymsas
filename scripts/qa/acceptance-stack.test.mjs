import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, mkdirSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createAcceptanceStack, startOwnedPostgres } from './acceptance-stack.mjs';

/**
 * The teardown of the local acceptance stack (GYM-77).
 *
 * Every failure mode is forced here: a provider that cannot close, a child
 * that ignores SIGTERM, a PostgreSQL stop that fails and a startup that dies
 * half way. The rules under test are the ones that keep the next run's
 * evidence trustworthy: every cleanup is attempted, the owned processes are
 * really gone, the cluster directory survives an unknown shutdown, and the
 * original error is never replaced by a cleanup error.
 */

function sleepingChild(ignoreSigterm = false) {
  const child = spawn(
    process.execPath,
    [
      '-e',
      ignoreSigterm
        ? "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 1000);"
        : "process.stdout.write('ready\\n'); setInterval(() => {}, 1000);",
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  return child;
}

/** Wait until the child installed its signal handler. */
async function ready(child) {
  await new Promise((resolve) => {
    child.stdout.once('data', resolve);
  });
}

function temporaryDirectory() {
  return mkdtempSync(join(tmpdir(), 'gymtrack-acceptance-'));
}

test('a provider that cannot close does not stop the other cleanups', async () => {
  const stack = createAcceptanceStack();
  const child = sleepingChild();
  stack.trackChild(child);
  stack.trackProvider({
    close: async () => {
      throw new Error('the provider refused to close');
    },
  });

  const failure = await stack.teardown().then(
    () => null,
    (caught) => caught,
  );
  assert.ok(failure, 'the cleanup failure has to be reported');
  assert.match(failure.message, /provider refused to close/);
  assert.equal(child.exitCode === null && child.signalCode === null, false, 'the child has to be gone');
  assert.equal(stack.owned().torndown, true);
});

test('a child that ignores SIGTERM is killed and the teardown still succeeds', async () => {
  const stack = createAcceptanceStack({ termGraceMs: 200, killGraceMs: 2_000 });
  const child = sleepingChild(true);
  await ready(child);
  stack.trackChild(child);

  const result = await stack.teardown();
  assert.deepEqual(result.failures, [], 'a child that can be killed is not a cleanup failure');
  // quarantine: #109 existing real-time sleep in test
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal(
    child.exitCode === null && child.signalCode === null,
    false,
    'the child has to be gone',
  );
  assert.equal(child.signalCode, 'SIGKILL', 'the child has to be killed, not left running');
});

test('a child that cannot be stopped at all is reported', async () => {
  const stack = createAcceptanceStack({ termGraceMs: 50, killGraceMs: 50 });
  // A child that refuses every signal, so the escalation cannot confirm it.
  stack.trackChild({
    pid: 4242,
    exitCode: null,
    signalCode: null,
    kill: () => undefined,
    once: () => undefined,
    off: () => undefined,
  });

  const failure = await stack.teardown().then(
    () => null,
    (caught) => caught,
  );
  assert.ok(failure);
  assert.match(failure.message, /did not exit after SIGTERM and SIGKILL/);
});

test('a PostgreSQL stop failure preserves the directory and reports its path', async () => {
  const stack = createAcceptanceStack();
  const directory = temporaryDirectory();
  stack.trackCluster({
    pgBin: join(directory, 'missing-bin'),
    dataDir: join(directory, 'data'),
    directory,
  });

  const failure = await stack.teardown().then(
    () => null,
    (caught) => caught,
  );
  assert.ok(failure);
  assert.match(failure.message, /did not confirm its shutdown/);
  assert.equal(existsSync(directory), true, 'the directory has to survive an unknown shutdown');
  assert.equal(stack.owned().preservedPath, directory);
  rmSync(directory, { recursive: true, force: true });
});

test('a confirmed shutdown removes the directory', async () => {
  const stack = createAcceptanceStack();
  const directory = temporaryDirectory();
  // A directory that already holds the "cluster" marker the stop command needs.
  const pgBin = join(directory, 'bin');
  const { mkdirSync, writeFileSync, chmodSync } = await import('node:fs');
  mkdirSync(pgBin, { recursive: true });
  const script = join(pgBin, 'pg_ctl');
  writeFileSync(script, '#!/bin/sh\nexit 3\n');
  chmodSync(script, 0o755);
  stack.trackCluster({ pgBin, dataDir: join(directory, 'data'), directory });

  await stack.teardown();
  assert.equal(existsSync(directory), false);
});

test('a startup failure keeps its own error, with the cleanup failures attached', async () => {
  const stack = createAcceptanceStack();
  const child = sleepingChild();
  stack.trackChild(child);
  stack.trackProvider({
    close: async () => {
      throw new Error('the provider refused to close');
    },
  });
  const startup = new Error('the API never became ready');

  const thrown = await stack.teardown(startup).then(
    () => null,
    (caught) => caught,
  );
  assert.equal(thrown, startup, 'the original failure has to survive the cleanup');
  assert.equal(thrown.message, 'the API never became ready');
  assert.deepEqual(thrown.cleanupFailures.length, 1);
  assert.match(thrown.cleanupFailures[0], /provider refused to close/);
});

test('teardown is idempotent', async () => {
  const stack = createAcceptanceStack();
  const child = sleepingChild();
  stack.trackChild(child);
  await stack.teardown();
  const second = await stack.teardown();
  assert.deepEqual(second.failures, []);
  assert.equal(stack.owned().torndown, true);
});

const pgBin = process.env.GYMTRACK_TEST_PG_BIN;
const pgSkip = pgBin ? false : 'GYMTRACK_TEST_PG_BIN is required for real startup coverage';

async function portAvailable(port) {
  const { createServer } = await import('node:net');
  const server = createServer();
  return new Promise((resolve) => {
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

test('journey startup owns a real server that launches then reports failure', { skip: pgSkip }, async () => {
  const stack = createAcceptanceStack();
  const { createServer } = await import('node:net');
  const listener = createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const original = new Error('startup reported failure after launch');
  let directory;
  let pid;
  try {
    try {
      startOwnedPostgres(stack, { pgBin, port, run(program, args) {
        execFileSync(program, args, { stdio: 'ignore', timeout: 60_000 });
        if (args.at(-1) === 'start') {
          directory = dirname(args[args.indexOf('-D') + 1]);
          pid = Number(readFileSync(join(directory, 'data/postmaster.pid'), 'utf8').split('\n')[0]);
          throw original;
        }
      } });
      assert.fail('startup must report failure');
    } catch (error) {
      assert.equal(error, original);
      assert.equal(await portAvailable(port), false, 'PostgreSQL really launched');
      await assert.rejects(stack.teardown(error), caught => caught === original);
    }
    assert.equal(await portAvailable(port), true, 'the owned listener must be closed');
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' });
    assert.equal(existsSync(directory), false, 'remove directory only after shutdown');
    await stack.teardown();
  } finally {
    // Exact owned cluster only; retain recovery even if a regression leaks it.
    if (directory && existsSync(directory)) {
      execFileSync(join(pgBin, 'pg_ctl'), ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' });
      rmSync(directory, { recursive: true });
    }
  }
});

test('initialization failure still releases the newly owned directory', () => {
  const stack = createAcceptanceStack();
  const original = new Error('initdb failed');
  assert.throws(() => startOwnedPostgres(stack, { pgBin: '/unused', port: 1, run() { throw original; } }), caught => caught === original);
  const directory = stack.owned().cluster.directory;
  return assert.rejects(stack.teardown(original), caught => caught === original).then(() => {
    assert.equal(existsSync(directory), false);
  });
});

test('pg_ctl status 4 preserves the unknown cluster and reports its path', async () => {
  const stack = createAcceptanceStack();
  const directory = temporaryDirectory();
  const bin = join(directory, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'pg_ctl'), '#!/bin/sh\nexit 4\n');
  chmodSync(join(bin, 'pg_ctl'), 0o755);
  stack.trackCluster({ pgBin: bin, dataDir: join(directory, 'data'), directory });
  try {
    await assert.rejects(stack.teardown(), error => error.message.includes(directory));
    assert.equal(existsSync(directory), true);
    assert.equal(stack.owned().preservedPath, directory);
  } finally { rmSync(directory, { recursive: true }); }
});
