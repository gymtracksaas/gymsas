import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, delimiter, dirname, join, posix } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bashPath } from './bash-path.mjs';

const scriptPath = fileURLToPath(new URL('./test-isolated.sh', import.meta.url));
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

// The fixtures below replace every executable the runner touches, so no real
// initdb, pg_ctl, vitest or PostgreSQL cluster is ever involved. Each case
// owns its temporary root and only removes paths inside it.
//
// The runner also asks the host who it is: as root it hands the cluster to the
// postgres account, and that account cannot traverse this private fixture
// parent, so the run failed before initdb. The id, chown and runuser doubles
// below make that identity explicit and fixture-local: they record the
// request, keep the current identity and never touch host ownership, so the
// same expectations hold whatever uid the test itself runs as.
const initdbStub = `#!/usr/bin/env bash
set -uo pipefail
if [[ "\${1:-}" == --version ]]; then
  printf 'initdb (PostgreSQL) %s.4\\n' "\${FIXTURE_PG_MAJOR:-17}"
  exit 0
fi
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
if [[ "\${1:-}" == --version ]]; then
  printf 'pg_ctl (PostgreSQL) %s.4\\n' "\${FIXTURE_PG_MAJOR:-17}"
  exit 0
fi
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
    rm -f "$FIXTURE_STATE_DIR/stopped"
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
printf '%s|%s\\n' "$GYMTRACK_TEST_DATABASE_SOCKET" "\${GYMTRACK_TEST_DATABASE_TEMPLATE:-}" >> "$FIXTURE_STATE_DIR/phases.log"
exit "\${FIXTURE_PNPM_EXIT:-0}"
`;

const nodeStub = `#!/usr/bin/env bash
set -uo pipefail
printf '%s\\n' "$*" >> "$FIXTURE_STATE_DIR/node.log"
exit "\${FIXTURE_NODE_EXIT:-0}"
`;

// The identity double answers the runner's only question about the host.
const idStub = `#!/usr/bin/env bash
set -uo pipefail
printf '%s\\n' "$*" >> "$FIXTURE_STATE_DIR/id.log"
if [[ "\${1:-}" != "-u" ]]; then
  printf 'fixture id stub answers only -u, got: %s\\n' "$*" >&2
  exit 2
fi
printf '%s\\n' "\${FIXTURE_SIMULATED_UID:-1000}"
`;

// The ownership double records the request and refuses anything that is not
// the runner's own cluster, so no host path is ever chowned.
const chownStub = `#!/usr/bin/env bash
set -uo pipefail
printf '%s\\n' "$*" >> "$FIXTURE_STATE_DIR/chown.log"
owner="\${1:-}"
target="\${2:-}"
if [[ "$owner" != "postgres:postgres" ]]; then
  printf 'fixture chown stub refuses the owner request: %s\\n' "$owner" >&2
  exit 2
fi
case "$target" in
  "$FIXTURE_ROOT"/tmp/*) ;;
  *)
    printf 'fixture chown stub refuses a path outside the fixture: %s\\n' "$target" >&2
    exit 2
    ;;
esac
exit 0
`;

// The dispatch double records the request and runs the fixture command with
// the current identity; no account is switched and no host command is run.
const runuserStub = `#!/usr/bin/env bash
set -uo pipefail
printf '%s\\n' "$*" >> "$FIXTURE_STATE_DIR/runuser.log"
if [[ "\${1:-}" != "-u" || "\${2:-}" != "postgres" || "\${3:-}" != "--" ]]; then
  printf 'fixture runuser stub refuses the request: %s\\n' "$*" >&2
  exit 2
fi
shift 3
if [[ $# -eq 0 ]]; then
  printf 'fixture runuser stub received no command to dispatch\\n' >&2
  exit 2
fi
command_path="$1"
shift
case "$command_path" in
  /*) ;;
  *) command_path="$(command -v "$command_path" 2>/dev/null || printf '%s' "$command_path")" ;;
esac
case "$command_path" in
  "$FIXTURE_ROOT"/bin/*) ;;
  *)
    printf 'fixture runuser stub refuses to dispatch outside the fixture: %s\\n' "$command_path" >&2
    exit 2
    ;;
esac
exec "$command_path" "$@"
`;

function writeStub(path, body) {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

function createFixture() {
  const root = mkdtempSync(join(tmpdir(), 'gymtrack-isolated-fixture-')).replaceAll('\\', '/');
  const bin = posix.join(root, 'bin');
  const state = join(root, 'state');
  const tmp = join(root, 'tmp');
  for (const directory of [bin, state, tmp]) mkdirSync(directory, { recursive: true });
  writeStub(join(bin, 'initdb'), initdbStub);
  writeStub(join(bin, 'pg_ctl'), pgCtlStub);
  writeStub(join(bin, 'pnpm'), pnpmStub);
  writeStub(join(bin, 'node'), nodeStub);
  writeStub(join(bin, 'id'), idStub);
  writeStub(join(bin, 'df'), '#!/usr/bin/env bash\nexit 1\n');
  writeStub(join(bin, 'chown'), chownStub);
  writeStub(join(bin, 'runuser'), runuserStub);
  return { root, bin, state, tmp };
}

// The runner decides how it owns the cluster from the identity it observes, so
// the fixtures simulate both answers instead of depending on the host uid.
const identities = [
  { name: 'non-root', uid: '1000', usesPostgresAccount: false },
  { name: 'root', uid: '0', usesPostgresAccount: true },
];

// Every run starts from empty logs, so each assertion reads only the run it
// belongs to. The stopped marker stays, because it is runner state.
const fixtureLogFiles = [
  'id.log',
  'chown.log',
  'runuser.log',
  'pg_ctl.log',
  'pnpm.log',
  'phases.log',
  'node.log',
  'data-dir',
];

function resetFixtureLogs(fixture) {
  for (const name of fixtureLogFiles) rmSync(join(fixture.state, name), { force: true });
}

function runRunner(fixture, identity, overrides = {}, args = ['test/member-api.integration.test.ts']) {
  resetFixtureLogs(fixture);
  const env = {
    ...process.env,
    PATH: `${fixture.bin}${delimiter}${process.env.PATH}`,
    TMPDIR: fixture.tmp,
    GYMTRACK_TEST_PG_BIN: fixture.bin,
    FIXTURE_STATE_DIR: fixture.state,
    FIXTURE_ROOT: fixture.root,
    FIXTURE_SIMULATED_UID: identity.uid,
    ...overrides,
  };
  const command = process.platform === 'win32'
    ? ['-c', 'export PATH="$(cygpath -u "$FIXTURE_ROOT/bin"):$PATH" TMPDIR="$FIXTURE_ROOT/tmp" && source "$0"', scriptPath, ...args]
    : [scriptPath, ...args];
  const result = spawnSync(bashPath(), command, {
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
function clusterDirectory(fixture, result) {
  const recorded = join(fixture.state, 'data-dir');
  // A failure before the fixture initdb records its directory must show the
  // runner's own diagnostic instead of hiding it behind this assertion.
  assert.ok(
    existsSync(recorded),
    `the fixture initdb recorded no data directory (runner exit ${result?.status ?? 'unknown'}): ${result?.stderr ?? ''}`,
  );
  return posix.dirname(readFileSync(recorded, 'utf8'));
}

function fixtureRequests(fixture) {
  const read = name => {
    const path = join(fixture.state, name);
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf8').split('\n').filter(line => line !== '');
  };
  return { id: read('id.log'), chown: read('chown.log'), runuser: read('runuser.log') };
}

/**
 * The runner may ask for the postgres account only when it believes it runs
 * as root. The doubles recorded the request; the host identity and ownership
 * were left untouched.
 */
function assertIdentityRequests(fixture, identity, cluster, expectedDispatches = ['initdb', 'pg_ctl']) {
  const requests = fixtureRequests(fixture);
  assert.ok(
    requests.id.includes('-u'),
    `the runner did not consult the simulated ${identity.name} identity`,
  );
  if (!identity.usesPostgresAccount) {
    assert.deepEqual(
      requests.chown,
      [],
      `a ${identity.name} run must not request postgres ownership`,
    );
    assert.deepEqual(
      requests.runuser,
      [],
      `a ${identity.name} run must not request a postgres dispatch`,
    );
    return;
  }
  assert.deepEqual(
    requests.chown,
    [`postgres:postgres ${cluster}`],
    'a root run must request postgres ownership of its own cluster',
  );
  assert.ok(requests.runuser.length > 0, 'a root run did not dispatch through the postgres identity');
  const dispatched = new Set();
  for (const request of requests.runuser) {
    assert.match(request, /^-u postgres -- /, `unexpected dispatch request: ${request}`);
    const command = request.slice('-u postgres -- '.length).split(' ')[0];
    assert.ok(command.startsWith(`${fixture.bin}/`), `the dispatch left the fixture: ${request}`);
    dispatched.add(basename(command));
  }
  for (const command of expectedDispatches) {
    assert.ok(
      dispatched.has(command),
      `a root run did not dispatch ${command} through the postgres identity`,
    );
  }
}

function withFixture(run) {
  const fixture = createFixture();
  try {
    return run(fixture);
  } finally {
    rmSync(fixture.root, { recursive: true, force: true });
  }
}

const cleanupScenarios = [
  {
    name: 'a confirmed shutdown of the running server removes the owned cluster',
    body: (fixture, identity) => {
      const result = runRunner(fixture, identity);
      const cluster = clusterDirectory(fixture, result);
      assert.equal(result.status, 0, `unexpected runner failure: ${result.stderr}`);
      assert.equal(existsSync(cluster), false, 'the stopped cluster directory was kept');
      assert.doesNotMatch(result.stderr, /not confirmed stopped/);
      assertIdentityRequests(fixture, identity, cluster);
    },
  },
  {
    name: 'an already stopped server still allows the owned cluster to be removed',
    body: (fixture, identity) => {
      const result = runRunner(fixture, identity, { FIXTURE_PG_CTL_STATUS_EXIT: '3' });
      const cluster = clusterDirectory(fixture, result);
      assert.equal(result.status, 0, `unexpected runner failure: ${result.stderr}`);
      assert.equal(existsSync(cluster), false, 'the stopped cluster directory was kept');
      assertIdentityRequests(fixture, identity, cluster);
    },
  },
  {
    name: 'an unknown shutdown state keeps the cluster directory and reports its path',
    body: (fixture, identity) => {
      const result = runRunner(fixture, identity, { FIXTURE_PG_CTL_STATUS_EXIT: '5' });
      const cluster = clusterDirectory(fixture, result);
      assert.notEqual(result.status, 0, 'an unknown shutdown must not report success');
      assert.equal(existsSync(cluster), true, 'the uncertain cluster directory was removed');
      assert.match(result.stderr, /not confirmed stopped/);
      assert.ok(
        result.stderr.includes(cluster),
        `the owned path was not reported: ${result.stderr}`,
      );
      assertIdentityRequests(fixture, identity, cluster);
    },
  },
  {
    name: 'an inaccessible data directory is an unknown state that keeps the cluster',
    body: (fixture, identity) => {
      const result = runRunner(fixture, identity, { FIXTURE_PG_CTL_STATUS_EXIT: '4' });
      const cluster = clusterDirectory(fixture, result);
      assert.notEqual(result.status, 0, 'an unknown shutdown must not report success');
      assert.equal(existsSync(cluster), true, 'the uncertain cluster directory was removed');
      assert.ok(
        result.stderr.includes(cluster),
        `the owned path was not reported: ${result.stderr}`,
      );
      assertIdentityRequests(fixture, identity, cluster);
    },
  },
  {
    name: 'a failed stop keeps the cluster directory and fails the run',
    body: (fixture, identity) => {
      const result = runRunner(fixture, identity, { FIXTURE_PG_CTL_STOP_EXIT: '1' });
      const cluster = clusterDirectory(fixture, result);
      assert.notEqual(result.status, 0, 'a failed shutdown must not report success');
      assert.equal(existsSync(cluster), true, 'the uncertain cluster directory was removed');
      assert.match(result.stderr, /pg_ctl stop exited with 1/);
      assert.ok(
        result.stderr.includes(cluster),
        `the owned path was not reported: ${result.stderr}`,
      );
      assertIdentityRequests(fixture, identity, cluster);
    },
  },
  {
    name: 'a failed initialization removes the partial cluster and keeps its exit status',
    body: (fixture, identity) => {
      const result = runRunner(fixture, identity, { FIXTURE_INITDB_EXIT: '1' });
      const cluster = clusterDirectory(fixture, result);
      assert.equal(result.status, 1, `the initialization failure was hidden: ${result.stderr}`);
      assert.equal(existsSync(cluster), false, 'the never started cluster directory was kept');
      // The failed initialization never reached the server controls.
      assertIdentityRequests(fixture, identity, cluster, ['initdb']);
    },
  },
  {
    name: 'a failing test command stays nonzero and the cluster is still cleaned up',
    body: (fixture, identity) => {
      const result = runRunner(fixture, identity, { FIXTURE_PNPM_EXIT: '3' });
      const cluster = clusterDirectory(fixture, result);
      assert.equal(result.status, 3, `the test failure was hidden: ${result.stderr}`);
      assert.equal(existsSync(cluster), false, 'the stopped cluster directory was kept');
      assertIdentityRequests(fixture, identity, cluster);
    },
  },
  {
    name: 'a cleanup failure does not replace an earlier test failure',
    body: (fixture, identity) => {
      const result = runRunner(fixture, identity, {
        FIXTURE_PNPM_EXIT: '3',
        FIXTURE_PG_CTL_STATUS_EXIT: '5',
      });
      const cluster = clusterDirectory(fixture, result);
      assert.equal(result.status, 3, `the test failure was replaced: ${result.stderr}`);
      assert.equal(existsSync(cluster), true, 'the uncertain cluster directory was removed');
      assertIdentityRequests(fixture, identity, cluster);
    },
  },
  {
    name: 'a repeated cleanup only releases the cluster of the run that owns it',
    body: (fixture, identity) => {
      const first = runRunner(fixture, identity, { FIXTURE_PG_CTL_STOP_EXIT: '1' });
      const firstCluster = clusterDirectory(fixture, first);
      assert.notEqual(first.status, 0, 'the failed shutdown must not report success');
      assert.equal(existsSync(firstCluster), true, 'the uncertain cluster directory was removed');
      assertIdentityRequests(fixture, identity, firstCluster);

      const second = runRunner(fixture, identity);
      const secondCluster = clusterDirectory(fixture, second);
      assert.notEqual(secondCluster, firstCluster);
      assert.equal(second.status, 0, `unexpected runner failure: ${second.stderr}`);
      assert.equal(existsSync(secondCluster), false, 'the stopped cluster directory was kept');
      assert.equal(
        existsSync(firstCluster),
        true,
        'a later run removed a directory owned by an earlier run',
      );
      assertIdentityRequests(fixture, identity, secondCluster);
    },
  },
];

for (const scenario of cleanupScenarios) {
  test(scenario.name, t => {
    for (const identity of identities) {
      t.diagnostic(`simulated identity: ${identity.name}`);
      withFixture(fixture => scenario.body(fixture, identity));
    }
  });
}

test('a failure before the fixture initdb exposes the runner diagnostic', t => {
  for (const identity of identities) {
    t.diagnostic(`simulated identity: ${identity.name}`);
    withFixture(fixture => {
      // The runner refuses to start without its binaries, so the fixture
      // initdb never records a data directory.
      if (process.platform === 'win32') rmSync(join(fixture.bin, 'initdb'));
      else chmodSync(join(fixture.bin, 'initdb'), 0o644);
      const result = runRunner(fixture, identity);
      assert.notEqual(result.status, 0, 'the unavailable binaries must fail the runner');
      assert.throws(
        () => clusterDirectory(fixture, result),
        error => {
          assert.match(error.message, /GYMTRACK_TEST_PG_BIN must contain executable PostgreSQL 17 initdb and pg_ctl/);
          assert.match(error.message, /runner exit 1/);
          return true;
        },
      );
    });
  }
});

test('an explicit database test selection is forwarded without the extra customer suite', () => {
  withFixture(fixture => {
    const result = runRunner(fixture, { uid: '1000' }, {}, ['test/member-api.integration.test.ts', 'test/plan-api.integration.test.ts', '--no-file-parallelism', '-t', 'new case']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(fixture.state, 'pnpm.log'), 'utf8'), /exec node ..\/..\/scripts\/dev\/run-vitest-files.mjs run --config vitest.config.database.ts --exclude \*\*\/database-security.integration.test.ts test\/member-api.integration.test.ts test\/plan-api.integration.test.ts --no-file-parallelism -t new case/);
    const nodeCalls = () => readFileSync(join(fixture.state, 'node.log'), 'utf8');
    assert.match(nodeCalls(), /customer-template\.mjs build\n.*customer-template\.mjs verify/);
    assert.doesNotMatch(nodeCalls(), /customer-database|cutover-apply/);
    const full = runRunner(fixture, { uid: '1000' }, {}, []);
    assert.equal(full.status, 0, full.stderr);
    assert.match(nodeCalls(), /customer-database\.test\.mjs/);
    assert.match(nodeCalls(), /cutover-apply\.test\.mjs/);
    assert.match(readFileSync(join(fixture.state, 'pnpm.log'), 'utf8'), /--exclude \*\*\/database-security\.integration\.test\.ts/);
    const phases = readFileSync(join(fixture.state, 'phases.log'), 'utf8').trim().split('\n').map(line => line.split('|'));
    assert.equal(phases.length, 2);
    assert.equal(phases[0][1], 'template_gymtrack');
    assert.equal(phases[1][1], '');
    assert.match(phases[1][0], /^\/tmp\/gymtrack-rls\./);
    assert.notEqual(phases[0][0], phases[1][0]);
    for (const [directory] of phases) assert.equal(existsSync(directory), false);
  });
});

test('the two CI parts together run everything the full run does', () => {
  withFixture(fixture => {
    const run = args => {
      const result = runRunner(fixture, { uid: '1000' }, {}, args);
      assert.equal(result.status, 0, result.stderr);
      const lines = name => readFileSync(join(fixture.state, name), 'utf8').trim().split('\n');
      const suites = lines('pnpm.log').filter(line => line.includes(' vitest run '));
      return {
        suites: suites.length,
        excluded: suites.flatMap(line => [...line.matchAll(/--exclude \*\*\/(\S+)/g)].map(match => match[1])).sort(),
        selected: lines('pnpm.log').flatMap(line => [...line.matchAll(/ test\/(\S+)/g)].map(match => match[1])).sort(),
        nodeTests: lines('node.log').filter(line => line.startsWith('--test ')),
      };
    };
    const security = 'database-security.integration.test.ts';
    const full = run([]);
    const suites = run(['--part=suites']);
    const policies = run(['--part=policies']);
    assert.deepEqual([full.suites, full.excluded, full.selected], [1, [security], [security]]);
    assert.equal(full.nodeTests.length, 2);
    assert.deepEqual([suites.suites, suites.selected, suites.nodeTests], [1, [], []]);
    assert.deepEqual(suites.excluded, [security, 'rls-initplan-parity.integration.test.ts']);
    assert.deepEqual([policies.suites, policies.selected, policies.nodeTests], [0, suites.excluded, full.nodeTests]);
    for (const args of [['--part=other'], ['--part='], ['--part=suites', 'test/member-api.integration.test.ts']]) {
      const refused = runRunner(fixture, { uid: '1000' }, {}, args);
      assert.equal(refused.status, 1);
      assert.match(refused.stderr, /^Usage: /);
    }
  });
});

test('a focused security run uses only a fresh cluster and forwards its test filter', () => {
  withFixture(fixture => {
    const file = 'apps/api/test/database-security.integration.test.ts';
    const result = runRunner(fixture, { uid: '1000' }, {}, ['--no-file-parallelism', file, '-t', 'policy']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(fixture.state, 'pnpm.log'), 'utf8'), /test\/database-security\.integration\.test\.ts --no-file-parallelism -t policy/);
    assert.equal(existsSync(join(fixture.state, 'node.log')), false);
    const directory = clusterDirectory(fixture, result);
    assert.match(directory, /^\/tmp\/gymtrack-rls\./);
    assert.equal(existsSync(directory), false);
  });
});

test('isolated database runner discovers PostgreSQL 17 on PATH and diagnoses an invalid override', t => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const discovered = runRunner(fixture, identities[0], { GYMTRACK_TEST_PG_BIN: '' });
  assert.equal(discovered.status, 0, discovered.stderr);
  assert.match(readFileSync(join(fixture.state, 'pg_ctl.log'), 'utf8'), /start/);
  for (const overrides of [{ GYMTRACK_TEST_PG_BIN: fixture.tmp }, { FIXTURE_PG_MAJOR: '16' }]) {
    const result = runRunner(fixture, identities[0], overrides);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /GYMTRACK_TEST_PG_BIN must contain executable PostgreSQL 17 initdb and pg_ctl/);
    assert.equal(existsSync(join(fixture.state, 'data-dir')), false);
  }
});
