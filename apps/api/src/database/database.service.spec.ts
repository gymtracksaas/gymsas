import { AsyncLocalStorage } from 'node:async_hooks';
import {
  DatabaseService,
  poolConnectionString,
  poolOptions,
  ReadAdmission,
  RUNTIME_DATABASE_CLIENT_OPTIONS,
} from './database.service.js';
import { boundedRead, EXPORT_READ_LIMITS, localStatementTimeoutSql, ReadBudgetExhausted, ReadDeadlineExceeded, ReadRequestCancelled, reserveReadStatement } from './read-budget.js';
import { EventEmitter } from 'node:events';
import type { Response } from 'express';
import { PgDialect } from 'drizzle-orm/pg-core';

describe('RUNTIME_DATABASE_CLIENT_OPTIONS', () => {
  it('allows four concurrent connections per Fluid Compute instance', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.max).toBe(4);
  });

  it('keeps prepared statements disabled for the pooler', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.prepare).toBe(false);
  });

  it('skips the per-connection array type lookup', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.fetch_types).toBe(false);
  });

  it('caps pooler connection attempts at ten seconds', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.connect_timeout).toBe(10);
  });

  it('keeps idle pooler connections warm for 25 seconds', () => {
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.idle_timeout).toBe(25);
  });

  it('is frozen so no caller can widen the runtime pool at runtime', () => {
    expect(Object.isFrozen(RUNTIME_DATABASE_CLIENT_OPTIONS)).toBe(true);
  });

  it('does not pin its own ssl option or any credential in application code', () => {
    expect(Object.keys(RUNTIME_DATABASE_CLIENT_OPTIONS).sort()).toEqual([
      'connect_timeout',
      'fetch_types',
      'idle_timeout',
      'max',
      'max_lifetime',
      'prepare',
    ]);
    expect(RUNTIME_DATABASE_CLIENT_OPTIONS.max_lifetime).toBe(1800);
    expect('ssl' in RUNTIME_DATABASE_CLIENT_OPTIONS).toBe(false);
  });
});

it('verifies the pooler certificate for required TLS', () => {
  const url = 'postgresql://runtime@aws-0-eu-west-1.pooler.supabase.com:6543/db?sslmode=require';
  expect(poolOptions(url)).toMatchObject({ ssl: { ca: expect.stringContaining('BEGIN CERTIFICATE'), rejectUnauthorized: true } });
  expect(poolOptions(url.replace('.com:', '.com.example:'))).not.toHaveProperty('ssl');
  expect(poolConnectionString('postgresql://runtime@pool.example:6543/db?sslmode=require'))
    .toBe('postgresql://runtime@pool.example:6543/db?sslmode=verify-full');
});

describe('DatabaseService.checkReadiness', () => {
  const readyRow = {
    current_user: 'gymtrack_runtime',
    session_user: 'gymtrack_runtime',
    rolsuper: false,
    rolbypassrls: false,
    organizations_rls: true,
    business_rls: true,
    credential_gate_rls: true,
    role_edit_rls: true,
    assignment_edit_rls: true,
    session_expiry_ready: true,
    staff_creation_rls: true,
    onboarding_cutover_allowed: true,
    owns_business_tables: false,
    credential_gate_probe_rows: 0,
    role_revision_probe_rows: 0,
    role_edit_intent_probe_rows: 0,
    staff_creation_probe_rows: 0,
    assignment_revision_probe_rows: 0,
    assignment_intent_probe_rows: 0,
  };

  function createService(query: ReturnType<typeof vi.fn<(...args: TemplateStringsArray[]) => Promise<unknown[]>>>) {
    const service = Object.create(DatabaseService.prototype) as DatabaseService;
    const tx = vi.fn(async (strings: TemplateStringsArray, ..._values: unknown[]) => {
      const text = strings.join(' ');
      if (text.includes("set_config('statement_timeout'")) return [];
      return query(strings);
    });
    const begin = vi.fn(async (_mode: string, work: (t: typeof tx) => Promise<unknown>) => work(tx));
    (service as unknown as { client: unknown }).client = Object.assign(query, { begin });
    return { service, tx, begin };
  }

  it('runs every schema probe in one batched statement on one client call', async () => {
    const client = vi.fn(async (..._args: TemplateStringsArray[]) => [readyRow]);
    const { service, tx, begin } = createService(client);

    await expect(service.checkReadiness()).resolves.toEqual({
      connection: 'available',
      runtimeRoleMatchesSessionUser: true,
      runtimeRoleBypassesRls: false,
      organizationsRlsActive: true,
      runtimeRoleIsExpected: true,
      runtimeRoleIsSuperuser: false,
      runtimeRoleOwnsBusinessTables: false,
      businessTablesRlsActive: true,
      credentialGateSchemaReady: true,
      roleEditSchemaReady: true,
      staffCreationSchemaReady: true,
      assignmentEditSchemaReady: true,
      sessionExpirySchemaReady: true,
    });
    expect(begin).toHaveBeenCalledTimes(1);
    expect(begin).toHaveBeenCalledWith('read only', expect.any(Function));
    expect(tx).toHaveBeenCalledTimes(2);
    expect(client).toHaveBeenCalledTimes(1);
    const timeoutSql = String(tx.mock.calls[0]?.[0]?.join(' '));
    expect(timeoutSql).toContain("set_config('statement_timeout', '5000', true)");
    expect(timeoutSql).toContain("set_config('lock_timeout', '2000', true)");
    const statement = String(client.mock.calls[0]?.[0]?.join(' '));
    expect(statement).toContain("'announcements'");
    expect(statement).toContain("WHERE n.nspname = 'app' AND c.relkind IN ('r', 'p')");
    expect(statement).toContain('MATERIALIZED');
    expect(statement).toContain('private.credential_gates');
    expect(statement).toContain('mutation_generation');
    expect(statement).toContain('app.staff_roles');
    expect(statement).toContain('edit_revision');
    expect(statement).toContain('private.staff_role_edit_intents');
    expect(statement).toContain('impact_snapshot');
    expect(statement).toContain('private.staff_provisioning_operations');
    expect(statement).toContain('app.staff_memberships');
    expect(statement).toContain('assignment_revision');
    expect(statement).toContain('private.staff_assignment_edit_intents');
  });

  it('keeps the onboarding cutover failure when its folded check is false', async () => {
    const client = vi.fn(async () => [
      { ...readyRow, onboarding_cutover_allowed: false },
    ]);
    const { service } = createService(client);

    await expect(service.checkReadiness()).rejects.toThrow(
      'Onboarding cutover schema is unavailable',
    );
    expect(client).toHaveBeenCalledTimes(1);
  });

  it('reports a false staff-creation check instead of throwing', async () => {
    const client = vi.fn(async () => [
      { ...readyRow, staff_creation_rls: false },
    ]);
    const { service } = createService(client);

    await expect(service.checkReadiness()).resolves.toMatchObject({
      staffCreationSchemaReady: false,
    });
  });

  it('fails closed when the batched statement returns no role row', async () => {
    const client = vi.fn(async () => []);
    const { service } = createService(client);

    await expect(service.checkReadiness()).rejects.toThrow(
      'Database readiness query returned no role',
    );
  });

  it('propagates a missing-column or revoked-grant failure from the probes', async () => {
    const client = vi.fn(async () => {
      throw new Error('permission denied for column mutation_generation');
    });
    const { service } = createService(client);

    await expect(service.checkReadiness()).rejects.toThrow(
      'permission denied for column mutation_generation',
    );
    expect(client).toHaveBeenCalledTimes(1);
  });
});
it('abandons a queued identity read before binding and skips late work', async () => {
  vi.useFakeTimers();
  try {
    const service = Object.create(DatabaseService.prototype) as DatabaseService;
    let release!: () => void;
    const queued = new Promise<void>((resolve) => { release = resolve; });
    const execute = vi.fn();
    const work = vi.fn();
    Object.assign(service, { readDb: {
      transaction: async (callback: (tx: object) => Promise<void>) => {
        await queued;
        return callback({ execute });
      },
    } });
    const failed = expect(service.withIdentity('user', work)).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    await vi.advanceTimersByTimeAsync(5_000);
    await failed;
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(execute).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});

it('lets a caller binder replace the default identity statement with its timeouts', async () => {
  const service = Object.create(DatabaseService.prototype) as DatabaseService;
  const execute = vi.fn(async () => []);
  const tx = { execute };
  Object.assign(service, { readDb: { transaction: async (callback: (tx: object) => Promise<unknown>) => callback(tx) } });
  const bind = vi.fn(async () => undefined);
  const work = vi.fn(async () => {
    expect(execute).not.toHaveBeenCalled();
    return 'result';
  });
  await expect(service.withIdentity('user', work, undefined, {
    acquisitionTimeoutMs: 2_000, statementTimeoutMs: 2_000, lockTimeoutMs: 500, signal: new AbortController().signal,
  }, 'light', bind)).resolves.toBe('result');
  expect(bind).toHaveBeenCalledExactlyOnceWith(tx, { authUserId: 'user', statementTimeoutMs: 2_000, lockTimeoutMs: 500 });
  bind.mockClear();
  await expect(service.withIdentity('user', work, undefined, undefined, 'light', bind)).resolves.toBe('result');
  expect(bind).toHaveBeenCalledExactlyOnceWith(tx, { authUserId: 'user' });
});

it('refuses the first query when identity binding spends the rest of the request deadline', async () => {
  let clock = 1_000;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
  try {
    const service = Object.create(DatabaseService.prototype) as DatabaseService;
    const execute = vi.fn(async () => {
      clock += 200;
      return [];
    });
    const work = vi.fn();
    Object.assign(service, { readDb: { transaction: async (callback: (tx: object) => Promise<void>) => callback({ execute }) } });
    await expect(service.withIdentity('user', work, undefined, {
      acquisitionTimeoutMs: 2_000, statementTimeoutMs: 5_000, lockTimeoutMs: 2_000, signal: new AbortController().signal, deadline: 1_150,
    })).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(execute).toHaveBeenCalledOnce();
    expect(work).not.toHaveBeenCalled();
  } finally {
    now.mockRestore();
  }
});

it('expires excess multi-gym reads outside the driver and admits fresh work after recovery', async () => {
  vi.useFakeTimers();
  try {
    const service = Object.create(DatabaseService.prototype) as DatabaseService;
    let release!: () => void;
    const busy = new Promise<void>((resolve) => { release = resolve; });
    const execute = vi.fn();
    const transaction = vi.fn(async (callback: (tx: object) => Promise<void>) => {
      await busy;
      return callback({ execute });
    });
    Object.assign(service, { readDb: { transaction } });
    const read = vi.fn(async () => 'fresh');
    const requests = Array.from({ length: 24 }, (_, i) => service.withIdentity(`gym-${i}`, read));
    const results = Promise.allSettled(requests);
    await vi.advanceTimersByTimeAsync(5_000);
    expect((await results).every(result => result.status === 'rejected')).toBe(true);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(transaction).toHaveBeenCalledTimes(4);
    expect(execute).not.toHaveBeenCalled();
    await expect(service.withIdentity('next', read)).resolves.toBe('fresh');
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it('resumes a queued read in the tracing context that queued it', async () => {
  const storage = new AsyncLocalStorage<number>();
  const admission = new ReadAdmission();
  const releases: Array<() => void> = [];
  const gates = [0, 1, 2, 3].map(() => new Promise<void>((resolve) => releases.push(resolve)));
  const observed: number[] = [];
  const run = (index: number) => storage.run(
    index,
    () => admission.run(
      async (callback) => {
        if (index < 4) await gates[index];
        return callback({} as never);
      },
      async () => {
        observed.push(storage.getStore() ?? -1);
      },
      {
        acquisitionTimeoutMs: 5_000,
        statementTimeoutMs: 5_000,
        lockTimeoutMs: 5_000,
        signal: new AbortController().signal,
      },
    ),
  );
  const requests = [0, 1, 2, 3, 4].map(run);
  releases[0]();
  await requests[4];
  for (const release of releases.slice(1)) release();
  await Promise.all(requests);
  expect([...observed].sort((left, right) => left - right)).toEqual([0, 1, 2, 3, 4]);
});

it('recovers a queue slot immediately after disconnect and rejects overflow', async () => {
  const admission = new ReadAdmission();
  let release!: () => void;
  const busy = new Promise<void>((resolve) => { release = resolve; });
  const controller = new AbortController();
  const work = vi.fn(async () => true);
  const run = (signal?: AbortSignal) => admission.run(async (callback) => {
    await busy;
    return callback({} as never);
  }, work, signal && {
    acquisitionTimeoutMs: 5_000, statementTimeoutMs: 5_000, lockTimeoutMs: 5_000, signal,
  });
  const pending = Array.from({ length: 35 }, () => run());
  const cancelled = run(controller.signal);
  await expect(run()).rejects.toMatchObject({ code: 'ETIMEDOUT' });
  controller.abort();
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
  pending.push(run());
  release();
  await Promise.all(pending);
  expect(work).toHaveBeenCalledTimes(36);
  await expect(run()).resolves.toBe(true);
});

function laneBudget(lane: 'light' | 'heavy', signal = new AbortController().signal) {
  return { acquisitionTimeoutMs: 5_000, statementTimeoutMs: 5_000, lockTimeoutMs: 5_000, signal, lane };
}

function heldRead(admission: ReadAdmission, lane: 'light' | 'heavy', signal?: AbortSignal) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const started = vi.fn();
  const done = admission.run(async (callback) => callback({} as never), async () => {
    started();
    await held;
    return lane;
  }, laneBudget(lane, signal));
  return { release, started, done };
}

it('caps heavy reads at two slots while light reads start immediately', async () => {
  const admission = new ReadAdmission();
  const heavy = [0, 1, 2].map(() => heldRead(admission, 'heavy'));
  await vi.waitFor(() => expect(heavy[1].started).toHaveBeenCalled());
  expect(heavy[2].started).not.toHaveBeenCalled();
  const light = [0, 1].map(() => heldRead(admission, 'light'));
  await vi.waitFor(() => expect(light[1].started).toHaveBeenCalled());
  expect(heavy[2].started).not.toHaveBeenCalled();
  light[0].release();
  await light[0].done;
  await Promise.resolve();
  expect(heavy[2].started).not.toHaveBeenCalled();
  heavy[0].release();
  await vi.waitFor(() => expect(heavy[2].started).toHaveBeenCalled());
  for (const read of [...heavy, ...light]) read.release();
  await Promise.all([...heavy, ...light].map((read) => read.done));
});

it('wakes a queued light read before a queued heavy read', async () => {
  const admission = new ReadAdmission();
  const busy = [heldRead(admission, 'heavy'), heldRead(admission, 'light'), heldRead(admission, 'light'), heldRead(admission, 'light')];
  await vi.waitFor(() => expect(busy[3].started).toHaveBeenCalled());
  const queuedHeavy = heldRead(admission, 'heavy');
  const queuedLight = heldRead(admission, 'light');
  busy[1].release();
  await vi.waitFor(() => expect(queuedLight.started).toHaveBeenCalled());
  expect(queuedHeavy.started).not.toHaveBeenCalled();
  busy[2].release();
  await vi.waitFor(() => expect(queuedHeavy.started).toHaveBeenCalled());
  for (const read of [...busy, queuedHeavy, queuedLight]) read.release();
  await Promise.all([...busy, queuedHeavy, queuedLight].map((read) => read.done));
});

it('releases a heavy slot when a running heavy read is aborted or times out', async () => {
  const admission = new ReadAdmission();
  const controller = new AbortController();
  const failing = admission.run(async (callback) => callback({} as never), async () => {
    await new Promise<void>((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }));
    return 'never';
  }, laneBudget('heavy', controller.signal));
  const timedOut = admission.run(async (callback) => callback({} as never), async () => {
    throw Object.assign(new Error('statement timeout'), { code: '57014' });
  }, laneBudget('heavy'));
  await expect(timedOut).rejects.toMatchObject({ code: '57014' });
  const next = heldRead(admission, 'heavy');
  await vi.waitFor(() => expect(next.started).toHaveBeenCalled());
  const blocked = heldRead(admission, 'heavy');
  await Promise.resolve();
  expect(blocked.started).not.toHaveBeenCalled();
  controller.abort();
  await expect(failing).rejects.toMatchObject({ name: 'AbortError' });
  await vi.waitFor(() => expect(blocked.started).toHaveBeenCalled());
  next.release();
  blocked.release();
  await Promise.all([next.done, blocked.done]);
});

it('acquires no slot for a request whose deadline already passed', async () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1_000);
  try {
    const service = Object.create(DatabaseService.prototype) as DatabaseService;
    const transaction = vi.fn();
    Object.assign(service, { readDb: { transaction } });
    await expect(service.withIdentity('user', vi.fn(), undefined, {
      acquisitionTimeoutMs: 2_000, statementTimeoutMs: 5_000, lockTimeoutMs: 2_000,
      signal: new AbortController().signal, deadline: 1_000,
    })).rejects.toBeInstanceOf(ReadBudgetExhausted);
    expect(transaction).not.toHaveBeenCalled();
  } finally {
    now.mockRestore();
  }
});

it('never starts the next query when a timeout update spends the last of the budget', async () => {
  let clock = 1_000;
  const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
  try {
    const execute = vi.fn(async () => {
      clock += 100;
      return [];
    });
    const budget = {
      acquisitionTimeoutMs: 2_000, statementTimeoutMs: 5_000, lockTimeoutMs: 2_000,
      signal: new AbortController().signal, deadline: 1_050,
    };
    await expect(reserveReadStatement({ execute } as never, budget)).rejects.toBeInstanceOf(ReadBudgetExhausted);
    expect(execute).toHaveBeenCalledOnce();
    clock = 1_050;
    await expect(reserveReadStatement({ execute } as never, budget)).rejects.toBeInstanceOf(ReadBudgetExhausted);
    expect(execute).toHaveBeenCalledOnce();
  } finally {
    now.mockRestore();
  }
});

it('aborts a bounded read on disconnect or deadline and releases its close listener', async () => {
  vi.useFakeTimers();
  try {
    const closed = Object.assign(new EventEmitter(), { destroyed: true, writableEnded: false });
    await expect(boundedRead(closed as unknown as Response, async (budget) => {
      budget.signal.throwIfAborted();
    })).rejects.toBeInstanceOf(ReadRequestCancelled);
    expect(closed.listenerCount('close')).toBe(0);

    const open = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false });
    const expired = expect(boundedRead(open as unknown as Response, (budget) => new Promise((_, reject) => {
      budget.signal.addEventListener('abort', () => reject(budget.signal.reason));
    }))).rejects.toBeInstanceOf(ReadDeadlineExceeded);
    await vi.advanceTimersByTimeAsync(8_000);
    await expired;
    expect(open.listenerCount('close')).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});

it('gives an export read its longer budget while keeping the default for other reads', async () => {
  const now = vi.spyOn(performance, 'now').mockReturnValue(1_000);
  try {
    const open = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false });
    const limitsOf = async (budget: { statementTimeoutMs: number; deadline?: number }) =>
      ({ statementTimeoutMs: budget.statementTimeoutMs, deadline: budget.deadline });
    await expect(boundedRead(open as unknown as Response, limitsOf))
      .resolves.toEqual({ statementTimeoutMs: 5_000, deadline: 8_000 });
    await expect(boundedRead(open as unknown as Response, limitsOf, EXPORT_READ_LIMITS))
      .resolves.toEqual({ statementTimeoutMs: 30_000, deadline: 60_000 });
    expect(open.listenerCount('close')).toBe(0);
  } finally {
    now.mockRestore();
  }
});

test('compiles a validated integer statement timeout without bound parameters', () => {
  const dialect = new PgDialect();
  expect(dialect.sqlToQuery(localStatementTimeoutSql(2_000))).toEqual({ sql: "SET LOCAL statement_timeout = '2000ms'", params: [] });
  expect(dialect.sqlToQuery(localStatementTimeoutSql(2_000.9)).sql).toBe("SET LOCAL statement_timeout = '2000ms'");
  for (const invalid of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() => localStatementTimeoutSql(invalid)).toThrow(RangeError);
  }
});

it('passes bounded write timeouts to the binder and sets them in the fallback path', async () => {
  const service = Object.create(DatabaseService.prototype) as DatabaseService;
  const execute = vi.fn<(query: unknown) => Promise<unknown[]>>(async () => []);
  const tx = { execute };
  Object.assign(service, { db: { transaction: async (callback: (tx: object) => Promise<unknown>) => callback(tx) } });
  const bind = vi.fn(async () => undefined);
  await expect(service.withIdentityWrite('user', async () => 'ok', bind)).resolves.toBe('ok');
  expect(bind).toHaveBeenCalledExactlyOnceWith(tx, {
    authUserId: 'user',
    statementTimeoutMs: 10_000,
    lockTimeoutMs: 3_000,
  });
  await expect(service.withIdentityWrite('user', async () => 'fallback')).resolves.toBe('fallback');
  expect(execute).toHaveBeenCalledOnce();
  const query = new PgDialect().sqlToQuery(execute.mock.calls[0]?.[0] as never);
  expect(query.sql).toContain("set_config('jit', 'off', true)");
  expect(query.sql).toContain("set_config('statement_timeout'");
  expect(query.sql).toContain("set_config('lock_timeout'");
  expect(query.params).toEqual(['user', '10000', '3000']);
});

it('limits concurrent anonymous read and write calls to one slot with merged timeouts', async () => {
  vi.useFakeTimers();
  try {
    const service = Object.create(DatabaseService.prototype) as DatabaseService;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let active = 0;
    let peak = 0;
    const execute = vi.fn<(query: unknown) => Promise<unknown[]>>(async () => []);
    const tx = { execute };
    const transaction = vi.fn(async (callback: (tx: object) => Promise<unknown>) => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        await held;
        return await callback(tx);
      } finally {
        active -= 1;
      }
    });
    Object.assign(service, { db: { transaction }, readDb: { transaction } });

    const first = service.withAnonymousWrite(async () => 'write');
    const second = expect(service.withAnonymousRead(async () => 'read')).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    await vi.advanceTimersByTimeAsync(0);
    expect(peak).toBe(1);
    expect(transaction).toHaveBeenCalledTimes(1);

    const third = expect(service.withAnonymousRead(async () => 'timeout')).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    await vi.advanceTimersByTimeAsync(1_000);
    await third;
    await second;

    release();
    await expect(first).resolves.toBe('write');
    expect(execute).toHaveBeenCalledOnce();
    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]?.[0] as never);
    expect(query.sql).toContain("set_config('statement_timeout', '5000', true)");
    expect(query.sql).toContain("set_config('lock_timeout', '2000', true)");
  } finally {
    vi.useRealTimers();
  }
});
