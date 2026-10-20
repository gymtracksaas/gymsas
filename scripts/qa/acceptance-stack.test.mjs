import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { createAcceptanceStack } from './acceptance-stack.mjs';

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
  writeFileSync(script, '#!/bin/sh\nexit 0\n');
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
