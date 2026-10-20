import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Used by the journey and its startup regression. Ownership precedes initdb
// and pg_ctl: start may launch the server even when its caller reports failure.
export function startOwnedPostgres(stack, { pgBin, port, run = execFileSync }) {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-admin-journey-'));
  const cluster = stack.trackCluster({ pgBin, directory, dataDir: join(directory, 'data'), startupAttempted: false });
  run(join(pgBin, 'initdb'), ['-D', cluster.dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  cluster.startupAttempted = true;
  run(join(pgBin, 'pg_ctl'), ['-D', cluster.dataDir, '-l', join(directory, 'server.log'),
    '-o', `-h 127.0.0.1 -p ${port} -k ${directory}`, '-w', 'start']);
  return cluster;
}

function clusterStopped(cluster) {
  try {
    execFileSync(join(cluster.pgBin, 'pg_ctl'), ['-D', cluster.dataDir, 'status'],
      { stdio: 'ignore', timeout: 10_000 });
    return false;
  } catch (error) {
    // pg_ctl: 3 = not running, 4 = inaccessible/unknown data directory.
    if (error.status === 3) return true;
    throw error;
  }
}

/**
 * The lifecycle of a local acceptance stack (GYM-77).
 *
 * The browser acceptance run owns real resources: a PostgreSQL cluster, the
 * API and web processes and a local identity provider. Teardown has to be
 * reliable, because a run that leaves a cluster behind or a child alive makes
 * the next run's evidence untrustworthy.
 *
 * The rules this module holds:
 *
 *   - a resource is recorded the moment it is acquired, so a failure during
 *     startup still releases what was already created;
 *   - every cleanup is attempted, even when an earlier one failed;
 *   - a child is stopped with SIGTERM and, if it does not exit, SIGKILL, and
 *     the exit is awaited before the next step;
 *   - the cluster directory is removed only after PostgreSQL confirmed its
 *     shutdown; otherwise the directory is preserved and its path reported;
 *   - the original failure is preserved, with the cleanup failures attached;
 *   - teardown is idempotent.
 */

const TERM_GRACE_MS = 5_000;
const KILL_GRACE_MS = 2_000;

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise((resolve) => {
    const onExit = () => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(false);
    }, timeoutMs);
    child.once('exit', onExit);
  });
}

export function createAcceptanceStack(options = {}) {
  const termGraceMs = options.termGraceMs ?? TERM_GRACE_MS;
  const killGraceMs = options.killGraceMs ?? KILL_GRACE_MS;
  const children = new Set();
  const failures = [];
  let provider = null;
  let cluster = null;
  let torndown = false;
  let preservedPath = null;

  function trackChild(child) {
    children.add(child);
    return child;
  }

  function trackProvider(value) {
    provider = value;
    return value;
  }

  function trackCluster(value) {
    cluster = value;
    return value;
  }

  async function stopChild(child) {
    if (child.exitCode !== null || child.signalCode !== null) return true;
    child.kill('SIGTERM');
    const stopped = await waitForExit(child, termGraceMs);
    if (stopped) return true;
    child.kill('SIGKILL');
    return waitForExit(child, killGraceMs);
  }

  /**
   * Release everything the run owns.
   *
   * `error` is the failure that ended the run. It is rethrown unchanged, with
   * the cleanup failures attached, so the operator sees the real cause first.
   */
  async function teardown(error) {
    if (torndown) return { failures: [...failures], preservedPath };
    torndown = true;

    if (provider) {
      try {
        await provider.close();
      } catch (caught) {
        failures.push(`the local identity provider did not close: ${caught?.message ?? caught}`);
      }
    }

    for (const child of children) {
      try {
        const stopped = await stopChild(child);
        if (!stopped) {
          failures.push(`the process ${child.pid} did not exit after SIGTERM and SIGKILL`);
        }
      } catch (caught) {
        failures.push(`the process ${child.pid} could not be stopped: ${caught?.message ?? caught}`);
      }
    }

    if (cluster) {
      let stopped = cluster.startupAttempted === false;
      try {
        if (!stopped && !clusterStopped(cluster)) {
          execFileSync(join(cluster.pgBin, 'pg_ctl'),
            ['-D', cluster.dataDir, '-m', 'immediate', '-w', 'stop'],
            { stdio: 'ignore', timeout: 60_000 });
        }
        if (!stopped) stopped = clusterStopped(cluster);
      } catch (caught) {
        failures.push(`PostgreSQL did not confirm its shutdown; preserved ${cluster.directory}: ${caught?.message ?? caught}`);
      }
      if (stopped) {
        try { rmSync(cluster.directory, { recursive: true, force: true }); }
        catch (caught) {
          preservedPath = cluster.directory;
          failures.push(`Could not remove owned directory ${cluster.directory}: ${caught?.message ?? caught}`);
        }
      } else {
        preservedPath = cluster.directory;
      }
    }

    if (error) {
      if (failures.length > 0) error.cleanupFailures = [...failures];
      if (preservedPath) error.preservedPath = preservedPath;
      throw error;
    }
    if (failures.length > 0) {
      const failure = new Error(`The acceptance stack could not be released cleanly: ${failures.join('; ')}`);
      failure.cleanupFailures = [...failures];
      throw failure;
    }
    return { failures: [], preservedPath };
  }

  return {
    trackChild,
    trackProvider,
    trackCluster,
    teardown,
    /** The resources the run currently owns, for the tests. */
    owned: () => ({
      children: [...children],
      provider,
      cluster,
      torndown,
      failures: [...failures],
      preservedPath,
    }),
  };
}
