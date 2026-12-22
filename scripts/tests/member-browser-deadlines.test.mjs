import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The CircleCI run step has no total-duration field, so the Member browser
// job carries its deadlines as a command-level GNU timeout. These tests prove
// the behaviour of that declared mechanism on synthetic fixtures: a success
// stays a success, a child failure and an expired deadline stay failures, and
// the replacement allows cleanup before the escalation. They prove nothing
// about the browser journey itself.

const configText = readFileSync(new URL('../../.github/workflows/browser-tests.yml', import.meta.url), 'utf8');

// The declared deadlines: a TERM first, a bounded grace, then the escalation.
const declaredDeadlines = [...configText.matchAll(/timeout --signal=TERM --kill-after=(\d+s) (\d+m)/g)]
  .map(match => ({ grace: match[1], duration: match[2] }));

// The fixtures run with a short deadline and a short grace. The declared form
// is the same; only the durations differ, so the suite stays fast.
const fixtureDeadline = '1s';
const fixtureGrace = '2s';

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gymtrack-member-browser-deadline-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeFixture(dir, name, body) {
  const path = join(dir, name);
  writeFileSync(path, body);
  return path;
}

// Runs the declared mechanism against a fixture script and reports the exit
// status and the elapsed time. The fixture is a child of the timeout process,
// so the termination signal reaches the fixture's own process tree.
function runUnderDeadline(script) {
  const started = Date.now();
  const result = spawnSync(
    'timeout',
    ['--signal=TERM', `--kill-after=${fixtureGrace}`, fixtureDeadline, 'bash', script],
    { encoding: 'utf8', timeout: 60_000 },
  );
  return {
    status: result.status,
    signal: result.signal,
    elapsedMs: Date.now() - started,
    stdout: result.stdout,
    stderr: result.stderr,
  };
}

test('the declared Member deadlines use a signal and a bounded termination grace', () => {
  const available = spawnSync('timeout', ['--version'], { encoding: 'utf8' });
  assert.equal(available.status, 0,
    'GNU timeout must be available: the image provides coreutils');

  assert.deepEqual(
    declaredDeadlines.map(deadline => deadline.duration).sort(),
    ['10m', '45m'],
    'the prerequisite and the journey keep their total deadlines',
  );
  for (const deadline of declaredDeadlines) {
    assert.equal(deadline.grace, '30s', 'the termination grace is bounded and declared');
  }
  assert.doesNotMatch(configText, /^\s*timeout:\s*\d+m$/m,
    'the run step declares no unsupported timeout field');
});

test('a command that succeeds under the deadline keeps its success', t => {
  const dir = tempDir(t);
  const script = writeFixture(dir, 'success.sh', 'echo done\nexit 0\n');
  const result = runUnderDeadline(script);
  assert.equal(result.status, 0, 'the deadline does not change a successful command');
  assert.match(result.stdout, /done/);
});

test('a child failure stays a failure and is not reported as a timeout', t => {
  const dir = tempDir(t);
  const script = writeFixture(dir, 'failure.sh', 'echo failing\nexit 7\n');
  const result = runUnderDeadline(script);
  assert.equal(result.status, 7, 'the child exit status is propagated unchanged');
  assert.notEqual(result.status, 0, 'a failing command cannot become a success');
  assert.notEqual(result.status, 124, 'a failing command is not reported as an expired deadline');
});

test('an expired deadline fails the command instead of passing it', t => {
  const dir = tempDir(t);
  const script = writeFixture(dir, 'expired.sh', 'sleep 30\n');
  const result = runUnderDeadline(script);
  assert.equal(result.status, 124, 'GNU timeout reports the expiry with 124');
  assert.notEqual(result.status, 0, 'an expired deadline cannot become a success');
  assert.ok(result.elapsedMs < 20_000, 'the expiry stops the command near the deadline');
});

test('a TERM-aware fixture cleans up before the escalation', t => {
  const dir = tempDir(t);
  const marker = join(dir, 'cleanup.txt');
  const script = writeFixture(dir, 'cleanup.sh',
    `trap 'echo cleaned > "${marker}"; exit 0' TERM\nsleep 30\n`);
  const result = runUnderDeadline(script);
  // The fixture handled the termination signal and ran its cleanup.
  assert.ok(existsSync(marker), 'the fixture cleanup runs on TERM before the escalation');
  assert.equal(readFileSync(marker, 'utf8').trim(), 'cleaned');
  // The cleanup does not convert the expiry into a success.
  assert.equal(result.status, 124, 'the expired deadline still fails the command');
  assert.notEqual(result.status, 0);
});

test('a command that ignores the termination signal is killed after the grace', t => {
  const dir = tempDir(t);
  const script = writeFixture(dir, 'stubborn.sh', 'trap "" TERM\nsleep 30\n');
  const result = runUnderDeadline(script);
  assert.notEqual(result.status, 0, 'an escalated command cannot become a success');
  // The escalation is a kill: either the deadline process died from SIGKILL
  // with the group, or it reported the killed child as 128 + SIGKILL.
  assert.ok(result.signal === 'SIGKILL' || result.status === 137,
    `the escalation ends the command with SIGKILL, got status ${result.status} signal ${result.signal}`);
  // The termination is bounded: the deadline plus the grace, not a hang.
  assert.ok(result.elapsedMs >= 1000, 'the command runs until the deadline expires');
  assert.ok(result.elapsedMs < 30_000, 'the escalation follows the declared grace');
});
