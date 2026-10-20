/**
 * GYM-90 — lifecycle tests for the local browser acceptance harness.
 *
 * The harness owns a disposable PostgreSQL cluster, a local auth server and
 * the API/web child processes. These tests force failures at each acquisition
 * point and prove that everything already taken is released, that the original
 * error stays the reported cause, and that no foreign process is touched.
 *
 * Only resources this harness owns are used: the cluster lives in this
 * harness's own temporary directory, and the occupied-port test starts a
 * listener that is only ever bound, never signalled by the harness.
 */
import { expect, test } from "@playwright/test";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  LOCAL_API_PORT,
  OwnedResources,
  attachCleanupFailures,
  inspectCluster,
  startMemberAcceptanceHarness,
  stopDisposableCluster,
  stopOwnedChild,
  type CleanupFailure,
  type HarnessStage,
  type PgCtlOutcome,
  type PgCtlRunner,
  type StoppableChild,
} from "./local-harness.ts";
import { LOCAL_AUTH_PORT } from "./local-auth-server.ts";

/** The temporary directories this harness creates, for leak detection. */
function clusterDirectories(): string[] {
  return readdirSync(tmpdir()).filter((name) => name.startsWith('gymtrack-gym90-'));
}

/**
 * Whether something is accepting connections on a loopback port.
 *
 * A connection attempt is used rather than a bind attempt: a port can refuse
 * a bind because of lingering sockets while nothing is listening on it, but a
 * refused connection means no process holds it.
 */
async function portAccepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host: '127.0.0.1' });
    const settle = (accepted: boolean): void => {
      socket.destroy();
      resolve(accepted);
    };
    socket.once('connect', () => settle(true));
    socket.once('error', () => settle(false));
    setTimeout(() => settle(false), 2_000).unref?.();
  });
}

/** Bind a loopback port, failing loudly instead of hanging. */
async function listenOn(server: Server, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: '127.0.0.1', reuseAddr: true }, resolve);
  });
}

/**
 * A child this harness owns, with a controllable exit.
 *
 * `exitsOn` lists the signals after which the child is considered gone, which
 * makes the graceful, escalated and unresponsive cases deterministic.
 */
function fakeChild(
  label: string,
  exitsOn: readonly NodeJS.Signals[],
): StoppableChild & { signals: NodeJS.Signals[] } {
  const signals: NodeJS.Signals[] = [];
  let running = true;
  let resolveExit!: (value: { code: number | null; signal: NodeJS.Signals | null }) => void;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      resolveExit = resolve;
    },
  );
  return {
    label,
    pid: 4242,
    isRunning: () => running,
    kill: (signal) => {
      signals.push(signal);
      if (exitsOn.includes(signal)) {
        running = false;
        resolveExit({ code: null, signal });
      }
      return true;
    },
    exited,
    signals,
  };
}

/** A `pg_ctl` runner that reports the given outcomes in order. */
function fakePgCtl(outcomes: readonly PgCtlOutcome[]): PgCtlRunner {
  let index = 0;
  return () => {
    const outcome = outcomes[Math.min(index, outcomes.length - 1)];
    index += 1;
    return outcome;
  };
}

test.describe("GYM-90 harness lifecycle", () => {
  test("a failure after Auth starts closes Auth and leaves the port free", async () => {
    const before = clusterDirectories();
    const forced = new Error('forced failure after auth');

    const error = await startMemberAcceptanceHarness(['members.read'], {
      onStage: (stage: HarnessStage) => {
        if (stage === 'cluster-started') throw forced;
      },
    }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    // The startup error is the reported cause.
    expect(error).toBe(forced);
    // Auth was released: its port can be bound again.
    expect(await portAccepts(LOCAL_AUTH_PORT)).toBe(false);
    // The cluster was never created, so nothing was left behind.
    expect(clusterDirectories()).toEqual(before);
  });

  test("a failure during migrations stops PostgreSQL and removes its directory", async () => {
    const before = clusterDirectories();
    const forced = new Error('forced failure before migrations');
    let clusterPort: number | undefined;

    const error = await startMemberAcceptanceHarness(['members.read'], {
      onStage: (stage, context) => {
        if (stage === 'before-migrations') {
          clusterPort = context.clusterPort;
          throw forced;
        }
      },
    }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBe(forced);
    // The temporary directory is gone: the shutdown was confirmed first.
    expect(clusterDirectories()).toEqual(before);
    // The cluster no longer listens.
    expect(clusterPort).toBeDefined();
    expect(await portAccepts(clusterPort!)).toBe(false);
    expect(await portAccepts(LOCAL_AUTH_PORT)).toBe(false);
  });

  test("a failure after the API starts cleans up the API and the cluster", async () => {
    const before = clusterDirectories();
    const forced = new Error('forced failure after the API started');

    const error = await startMemberAcceptanceHarness(['members.read'], {
      onStage: (stage: HarnessStage) => {
        if (stage === 'web-started') throw forced;
      },
    }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBe(forced);
    // The API child is gone and the cluster is released.
    expect(await portAccepts(LOCAL_API_PORT)).toBe(false);
    expect(clusterDirectories()).toEqual(before);
    expect(await portAccepts(LOCAL_AUTH_PORT)).toBe(false);
  });

  test("stop() is idempotent and safe to call twice", async () => {
    const acceptance = await startMemberAcceptanceHarness(['members.read']);
    await acceptance.stop();
    // A second stop must not throw and must not stop anything twice.
    await expect(acceptance.stop()).resolves.toBeUndefined();
    expect(await portAccepts(LOCAL_API_PORT)).toBe(false);
    expect(await portAccepts(LOCAL_AUTH_PORT)).toBe(false);
  });

  test('a cleanup failure does not stop the other cleanup attempts', async () => {
    const owned = new OwnedResources();
    const attempted: string[] = [];
    owned.own('first', () => {
      attempted.push('first');
    });
    owned.own('second', () => {
      attempted.push('second');
      throw new Error('cleanup step failed');
    });
    owned.own('third', () => {
      attempted.push('third');
    });

    const failures = await owned.clean();
    // Every step was attempted, newest first, despite the middle one failing.
    expect(attempted).toEqual(['third', 'second', 'first']);
    expect(failures).toHaveLength(1);
    expect(failures[0]?.label).toBe('second');
    // A second clean is a no-op.
    expect(await owned.clean()).toEqual([]);
  });

  test('a port occupied by another process fails safely and leaves that process running', async () => {
    const before = clusterDirectories();
    const occupant: Server = createServer();
    const occupantSockets = new Set<Socket>();
    occupant.on('connection', (socket) => {
      occupantSockets.add(socket);
      socket.on('close', () => occupantSockets.delete(socket));
    });
    await listenOn(occupant, LOCAL_API_PORT);

    try {
      const error = await startMemberAcceptanceHarness(['members.read']).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );
      // The harness refused to start rather than trusting the occupant.
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/exited before it became ready/);
      // The occupant is untouched: it still holds the port and still answers.
      expect(await portAccepts(LOCAL_API_PORT)).toBe(true);
      // The cluster and the auth server were released.
      expect(clusterDirectories()).toEqual(before);
      expect(await portAccepts(LOCAL_AUTH_PORT)).toBe(false);
    } finally {
      // The harness's aborted readiness probe can leave a connection open on
      // this listener; drop it so the close below cannot wait on it.
      for (const socket of occupantSockets) socket.destroy();
      await Promise.race([
        new Promise<void>((resolve) => occupant.close(() => resolve())),
        new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
      ]);
    }
  });

  test("a startup failure keeps the original error and reports the cleanup failure", async () => {
    const before = clusterDirectories();
    const forced = new Error('forced startup failure');
    const cleanupFailure = new Error('cluster release failed');
    let clusterDirectory: string | undefined;
    let clusterPort: number | undefined;

    try {
      const error = await startMemberAcceptanceHarness(['members.read'], {
        // Force the owned cluster release to fail, without touching PostgreSQL.
        stopCluster: (directory) => {
          // The owned directory is recorded here as well, so the teardown
          // still knows it when the failure happened before the stage hook.
          clusterDirectory ??= directory;
          throw cleanupFailure;
        },
        onStage: (stage, context) => {
          if (stage === 'before-migrations') {
            clusterDirectory = context.clusterDirectory;
            clusterPort = context.clusterPort;
            throw forced;
          }
        },
      }).then(
        () => undefined,
        (thrown: unknown) => thrown,
      );

      // The startup error remains the thrown error.
      expect(error).toBe(forced);
      expect((error as Error).message).toBe('forced startup failure');
      // The cleanup failure is reported against its own label, without replacing
      // the original cause.
      const failures = (error as { cleanupFailures?: CleanupFailure[] }).cleanupFailures ?? [];
      expect(failures).toHaveLength(1);
      expect(failures[0]?.label).toBe('disposable cluster');
      expect(failures[0]?.error).toBe(cleanupFailure);
      // The other cleanup steps were still attempted: Auth was released even
      // though the cluster release failed.
      expect(await portAccepts(LOCAL_AUTH_PORT)).toBe(false);
      // The directory of the cluster that could not be released is kept.
      expect(clusterDirectory).toBeDefined();
      expect(existsSync(clusterDirectory!)).toBe(true);
    } finally {
      // The real teardown: this cluster is a real PostgreSQL, so it is stopped
      // before its directory goes away. The directory is never removed as a
      // fallback: if the shutdown cannot be confirmed, the directory is kept
      // and this test fails with its path.
      if (clusterDirectory !== undefined) {
        stopDisposableCluster(clusterDirectory);
        // The cluster is gone: its port refuses connections and its directory
        // no longer exists.
        expect(existsSync(clusterDirectory)).toBe(false);
        if (clusterPort !== undefined) {
          expect(await portAccepts(clusterPort)).toBe(false);
        }
      }
    }
    expect(clusterDirectories()).toEqual(before);
  });

  test("nested cleanup failures are preserved, not replaced", async () => {
    // The inner harness records its own cleanup failure on the startup error;
    // the outer cleanup then fails as well. Both must survive.
    const owned = new OwnedResources();
    const inner = new Error('inner startup failure');
    const innerCleanup = new Error('inner cleanup failed');
    const outerCleanup = new Error('outer cleanup failed');

    // Reproduce the attachment the harness performs, then attach an outer
    // failure to the same error.
    const failures = await owned.clean();
    expect(failures).toEqual([]);
    const withInner = Object.defineProperty(inner, 'cleanupFailures', {
      value: [{ label: 'disposable cluster', error: innerCleanup }],
      enumerable: false,
      configurable: true,
      writable: true,
    });
    const merged = attachCleanupFailures(withInner as Error, [
      { label: 'auth server', error: outerCleanup },
    ]);
    const recorded = (merged as { cleanupFailures?: CleanupFailure[] }).cleanupFailures ?? [];
    expect(recorded).toHaveLength(2);
    expect(recorded[0]?.error).toBe(innerCleanup);
    expect(recorded[1]?.label).toBe('auth server');
    expect(recorded[1]?.error).toBe(outerCleanup);
  });
});

test.describe("GYM-90 owned child shutdown", () => {
  test("a child that exits on SIGTERM is stopped without escalation", async () => {
    const child = fakeChild('API process', ['SIGTERM']);
    await stopOwnedChild(child, { timeoutMs: 500 });
    expect(child.signals).toEqual(['SIGTERM']);
  });

  test('a child that ignores SIGTERM is escalated to SIGKILL, and the escalation is confirmed', async () => {
    const child = fakeChild('API process', ['SIGKILL']);
    await stopOwnedChild(child, { timeoutMs: 500 });
    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  test("a child that survives both signals is reported as a cleanup failure", async () => {
    const child = fakeChild('API process', []);
    const failure = await stopOwnedChild(child, { timeoutMs: 50 }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );
    expect(failure).toBeInstanceOf(Error);
    // The failure identifies the owned child.
    expect((failure as Error).message).toContain('API process');
    expect((failure as Error).message).toContain('4242');
    expect(child.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  test("a child that never started is not signalled", async () => {
    const child = fakeChild('API process', []);
    const withoutPid: StoppableChild = { ...child, pid: undefined };
    await stopOwnedChild(withoutPid, { timeoutMs: 50 });
    expect(child.signals).toEqual([]);
  });
});

test.describe("GYM-90 disposable cluster state", () => {
  test("an inspection failure preserves the directory and reports the cause", () => {
    const directory = mkdtempSync(join(tmpdir(), 'gymtrack-gym90-state-'));
    mkdirSafe(join(directory, 'data'));
    try {
      const failure = (() => {
        try {
          stopDisposableCluster(
            directory,
            fakePgCtl([{ kind: 'failed', error: new Error('pg_ctl missing') }]),
          );
          return undefined;
        } catch (thrown) {
          return thrown;
        }
      })();
      expect(failure).toBeInstanceOf(Error);
      // The directory is kept, and the path and cause are reported.
      expect((failure as Error).message).toContain(directory);
      expect((failure as Error).message).toContain('pg_ctl missing');
      expect(existsSync(directory)).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("an unexpected pg_ctl status is treated as unknown, not as stopped", () => {
    const directory = mkdtempSync(join(tmpdir(), 'gymtrack-gym90-state-'));
    mkdirSafe(join(directory, 'data'));
    try {
      expect(
        inspectCluster(join(directory, 'data'), fakePgCtl([{ kind: 'exited', status: 9 }])),
      ).toEqual({ state: 'unknown', cause: 'pg_ctl status exited with 9' });
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("a confirmed shutdown permits the directory to be removed", () => {
    const directory = mkdtempSync(join(tmpdir(), 'gymtrack-gym90-state-'));
    const dataDirectory = join(directory, 'data');
    mkdirSafe(dataDirectory);
    try {
      // status -> running, stop -> ok, status -> not running.
      stopDisposableCluster(
        directory,
        fakePgCtl([
          { kind: 'exited', status: 0 },
          { kind: 'exited', status: 0 },
          { kind: 'exited', status: 3 },
        ]),
      );
      expect(existsSync(directory)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("a failed shutdown preserves the directory and reports it", () => {
    const directory = mkdtempSync(join(tmpdir(), 'gymtrack-gym90-state-'));
    const dataDirectory = join(directory, 'data');
    mkdirSafe(dataDirectory);
    try {
      const failure = (() => {
        try {
          stopDisposableCluster(
            directory,
            fakePgCtl([
              { kind: 'exited', status: 0 },
              { kind: 'exited', status: 1 },
            ]),
          );
          return undefined;
        } catch (thrown) {
          return thrown;
        }
      })();
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain(directory);
      expect(existsSync(directory)).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("an inaccessible data directory is unknown, and the directory is preserved", () => {
    const directory = mkdtempSync(join(tmpdir(), 'gymtrack-gym90-state-'));
    const dataDirectory = join(directory, 'data');
    mkdirSafe(dataDirectory);
    try {
      const failure = (() => {
        try {
          stopDisposableCluster(directory, fakePgCtl([{ kind: 'exited', status: 4 }]));
          return undefined;
        } catch (thrown) {
          return thrown;
        }
      })();
      expect(failure).toBeInstanceOf(Error);
      // The path and the cause are reported.
      expect((failure as Error).message).toContain(directory);
      expect((failure as Error).message).toContain('exit status 4');
      // The directory is kept: an inaccessible data directory is not a
      // confirmed shutdown.
      expect(existsSync(directory)).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("a shutdown that the final inspection cannot confirm preserves the directory", () => {
    const directory = mkdtempSync(join(tmpdir(), 'gymtrack-gym90-state-'));
    const dataDirectory = join(directory, 'data');
    mkdirSafe(dataDirectory);
    try {
      // status -> running, stop -> ok, status -> inaccessible data directory.
      const failure = (() => {
        try {
          stopDisposableCluster(
            directory,
            fakePgCtl([
              { kind: 'exited', status: 0 },
              { kind: 'exited', status: 0 },
              { kind: 'exited', status: 4 },
            ]),
          );
          return undefined;
        } catch (thrown) {
          return thrown;
        }
      })();
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain(directory);
      expect(existsSync(directory)).toBe(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("a confirmed not-running status still permits the directory to be removed", () => {
    const directory = mkdtempSync(join(tmpdir(), 'gymtrack-gym90-state-'));
    const dataDirectory = join(directory, 'data');
    mkdirSafe(dataDirectory);
    try {
      // status -> not running: nothing is running, so nothing is stopped and
      // the directory is released.
      stopDisposableCluster(directory, fakePgCtl([{ kind: 'exited', status: 3 }]));
      expect(existsSync(directory)).toBe(false);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

/** Create a directory for the fixture, ignoring an existing one. */
function mkdirSafe(path: string): void {
  mkdirSync(path, { recursive: true });
}
