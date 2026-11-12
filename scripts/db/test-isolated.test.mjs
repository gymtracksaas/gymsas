import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptPath = fileURLToPath(new URL('./test-isolated.sh', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// The fixtures below replace every executable the runner touches, so no real
// initdb, pg_ctl, vitest or PostgreSQL cluster is ever involved. Each case
// owns its temporary root and only removes paths inside it.
const initdbStub = `#!/usr/bin/env bash
set -uo pipefail
data_dir=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    -D) data_dir="$2"; shift 2 ;;
    *) shift ;;
  esac
done
printf '%s' "$data_dir" > "$FIXTURE_STATE_DIR/data-dir"
if [[ "\${FIXTURE_INITDB_EXIT:-0}" != "0" ]]; then
  printf 'fixture initdb failed\\n' >&2
  exit "$FIXTURE_INITDB_EXIT"
fi
mkdir -p "$data_dir"
`;

const pgCtlStub = `#!/usr/bin/env bash
set -uo pipefail
action=''
for arg in "$@"; do
  case "$arg" in
    status|start|stop) action="$arg" ;;
  esac
done
printf '%s\\n' "$*" >> "$FIXTURE_STATE_DIR/pg_ctl.log"
case "$action" in
  status)
    if [[ -f "$FIXTURE_STATE_DIR/stopped" ]]; then
      exit "\${FIXTURE_PG_CTL_STOPPED_STATUS_EXIT:-3}"
    fi
    exit "\${FIXTURE_PG_CTL_STATUS_EXIT:-0}"
    ;;
  start)
    exit "\${FIXTURE_PG_CTL_START_EXIT:-0}"
    ;;
  stop)
    if [[ "\${FIXTURE_PG_CTL_STOP_EXIT:-0}" == "0" ]]; then
      : > "$FIXTURE_STATE_DIR/stopped"
    fi
    exit "\${FIXTURE_PG_CTL_STOP_EXIT:-0}"
    ;;
esac
exit 0
`;

const pnpmStub = `#!/usr/bin/env bash
set -uo pipefail
printf '%s\\n' "$*" >> "$FIXTURE_STATE_DIR/pnpm.log"
exit "\${FIXTURE_PNPM_EXIT:-0}"
`;

const nodeStub = `#!/usr/bin/env bash
set -uo pipefail
printf '%s\\n' "$*" >> "$FIXTURE_STATE_DIR/node.log"
exit "\${FIXTURE_NODE_EXIT:-0}"
`;

function writeStub(path, body) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'gymtrack-isolated-fixture-'));
  const bin = join(root, 'bin');
  const state = join(root, 'state');
  const tmp = join(root, 'tmp');
  for (const directory of [bin, state, tmp]) mkdirSync(directory, { recursive: true });
  writeStub(join(bin, 'initdb'), initdbStub);
  writeStub(join(bin, 'pg_ctl'), pgCtlStub);
  writeStub(join(bin, 'pnpm'), pnpmStub);
  writeStub(join(bin, 'node'), nodeStub);
  return { root, bin, state, tmp };
}

/** Run the real runner with the fixture executables on PATH. */
function runRunner(fixture, overrides = {}) {
  const env = {
    ...process.env,
    PATH: `${fixture.bin}:${process.env.PATH}`,
    TMPDIR: fixture.tmp,
    GYMTRACK_TEST_PG_BIN: fixture.bin,
    FIXTURE_STATE_DIR: fixture.state,
    ...overrides,
  };
  const result = spawnSync('bash', [scriptPath], {
    cwd: repoRoot,
    env,
    encoding: 'utf8',
  });
  assert.equal(result.error, undefined, `the runner could not be started: ${result.error}`);
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
  };
}

/** The cluster directory the runner created for the last run. */
function clusterDirectory(fixture) {
  const recorded = join(fixture.state, 'data-dir');
  assert.ok(existsSync(recorded), 'the fixture initdb recorded no data directory');
  return dirname(readFileSync(recorded, 'utf8'));
}

function withFixture(run) {
  const fixture = createFixture();
  try {
    return run(fixture);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

test('a confirmed shutdown of the running server removes the owned cluster', () => {
  withFixture(fixture => {
    const result = runRunner(fixture);
    const cluster = clusterDirectory(fixture);
    assert.equal(result.status, 0, `unexpected runner failure: ${result.stderr}`);
    assert.equal(existsSync(cluster), false, 'the stopped cluster directory was kept');
    assert.doesNotMatch(result.stderr, /not confirmed stopped/);
  });
});

test('an already stopped server still allows the owned cluster to be removed', () => {
  withFixture(fixture => {
    const result = runRunner(fixture, { FIXTURE_PG_CTL_STATUS_EXIT: '3' });
    const cluster = clusterDirectory(fixture);
    assert.equal(result.status, 0, `unexpected runner failure: ${result.stderr}`);
    assert.equal(existsSync(cluster), false, 'the stopped cluster directory was kept');
  });
});

test('an unknown shutdown state keeps the cluster directory and reports its path', () => {
  withFixture(fixture => {
    const result = runRunner(fixture, { FIXTURE_PG_CTL_STATUS_EXIT: '5' });
    const cluster = clusterDirectory(fixture);
    assert.notEqual(result.status, 0, 'an unknown shutdown must not report success');
    assert.equal(existsSync(cluster), true, 'the uncertain cluster directory was removed');
    assert.match(result.stderr, /not confirmed stopped/);
    assert.ok(
      result.stderr.includes(cluster),
      `the owned path was not reported: ${result.stderr}`,
    );
  });
});

test('an inaccessible data directory is an unknown state that keeps the cluster', () => {
  withFixture(fixture => {
    const result = runRunner(fixture, { FIXTURE_PG_CTL_STATUS_EXIT: '4' });
    const cluster = clusterDirectory(fixture);
    assert.notEqual(result.status, 0, 'an unknown shutdown must not report success');
    assert.equal(existsSync(cluster), true, 'the uncertain cluster directory was removed');
    assert.ok(
      result.stderr.includes(cluster),
      `the owned path was not reported: ${result.stderr}`,
    );
  });
});

test('a failed stop keeps the cluster directory and fails the run', () => {
  withFixture(fixture => {
    const result = runRunner(fixture, { FIXTURE_PG_CTL_STOP_EXIT: '1' });
    const cluster = clusterDirectory(fixture);
    assert.notEqual(result.status, 0, 'a failed shutdown must not report success');
    assert.equal(existsSync(cluster), true, 'the uncertain cluster directory was removed');
    assert.match(result.stderr, /pg_ctl stop exited with 1/);
    assert.ok(
      result.stderr.includes(cluster),
      `the owned path was not reported: ${result.stderr}`,
    );
  });
});

test('a failed initialization removes the partial cluster and keeps its exit status', () => {
  withFixture(fixture => {
    const result = runRunner(fixture, { FIXTURE_INITDB_EXIT: '1' });
    const cluster = clusterDirectory(fixture);
    assert.equal(result.status, 1, `the initialization failure was hidden: ${result.stderr}`);
    assert.equal(existsSync(cluster), false, 'the never started cluster directory was kept');
  });
});

test('a failing test command stays nonzero and the cluster is still cleaned up', () => {
  withFixture(fixture => {
    const result = runRunner(fixture, { FIXTURE_PNPM_EXIT: '3' });
    const cluster = clusterDirectory(fixture);
    assert.equal(result.status, 3, `the test failure was hidden: ${result.stderr}`);
    assert.equal(existsSync(cluster), false, 'the stopped cluster directory was kept');
  });
});

test('a cleanup failure does not replace an earlier test failure', () => {
  withFixture(fixture => {
    const result = runRunner(fixture, {
      FIXTURE_PNPM_EXIT: '3',
      FIXTURE_PG_CTL_STATUS_EXIT: '5',
    });
    const cluster = clusterDirectory(fixture);
    assert.equal(result.status, 3, `the test failure was replaced: ${result.stderr}`);
    assert.equal(existsSync(cluster), true, 'the uncertain cluster directory was removed');
  });
});

test('a repeated cleanup only releases the cluster of the run that owns it', () => {
  withFixture(fixture => {
    const first = runRunner(fixture, { FIXTURE_PG_CTL_STOP_EXIT: '1' });
    const firstCluster = clusterDirectory(fixture);
    assert.notEqual(first.status, 0, 'the failed shutdown must not report success');
    assert.equal(existsSync(firstCluster), true, 'the uncertain cluster directory was removed');

    const second = runRunner(fixture);
    const secondCluster = clusterDirectory(fixture);
    assert.notEqual(secondCluster, firstCluster);
    assert.equal(second.status, 0, `unexpected runner failure: ${second.stderr}`);
    assert.equal(existsSync(secondCluster), false, 'the stopped cluster directory was kept');
    assert.equal(
      existsSync(firstCluster),
      true,
      'a later run removed a directory owned by an earlier run',
    );
  });
});
