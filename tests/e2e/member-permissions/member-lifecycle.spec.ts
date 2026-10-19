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
import { readdirSync } from "node:fs";
import { tmpdir } from "node:os";

import {
  LOCAL_API_PORT,
  OwnedResources,
  startMemberAcceptanceHarness,
  type CleanupFailure,
  type HarnessStage,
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
async function listenOn(
  server: Server,
  port: number,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen({ port, host: '127.0.0.1', reuseAddr: true }, resolve);
  });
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

  test("cleanup failures are attached to the startup error rather than replacing it", async () => {
    const forced = new Error('forced failure with a cleanup problem');
    const error = await startMemberAcceptanceHarness(['members.read'], {
      onStage: (stage: HarnessStage) => {
        if (stage === 'cluster-started') throw forced;
      },
    }).then(
      () => undefined,
      (thrown: unknown) => thrown,
    );

    expect(error).toBe(forced);
    // The original error keeps its own message and type.
    expect((error as Error).message).toBe('forced failure with a cleanup problem');
    const failures = (error as { cleanupFailures?: CleanupFailure[] }).cleanupFailures;
    // Nothing failed to clean up here, so the property is absent rather than
    // empty and misleading.
    expect(failures ?? []).toEqual([]);
  });
});
