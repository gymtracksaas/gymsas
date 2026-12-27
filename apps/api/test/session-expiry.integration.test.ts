import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../src/auth/auth-user.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { SessionActivityService } from '../src/auth/session-activity.service.js';
import { customerFixture, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';

const { atlas, atlasOwner, atlasManager } = customerFixture;
const HOUR = 3_600_000;
const MINUTE = 60_000;

let harness: CustomerPostgresHarness;
let gate: CredentialGateService;
let activity: SessionActivityService;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 4 });
  gate = new CredentialGateService(harness.database);
  activity = new SessionActivityService(gate);
}, 180_000);

afterAll(async () => {
  if (harness) await harness.close();
});

async function openSession(ages: { created: string | null; active?: string }, userId = atlasOwner): Promise<AuthenticatedUser> {
  const sessionId = randomUUID();
  await harness.admin`INSERT INTO auth.sessions (id, user_id, created_at)
    VALUES (${sessionId}, ${userId}, clock_timestamp() - ${ages.created}::interval)`;
  if (ages.active) {
    await harness.admin`INSERT INTO realtime_auth.session_activity (session_id, auth_user_id, session_created_at, last_activity_at)
      SELECT id, user_id, created_at, clock_timestamp() - ${ages.active}::interval FROM auth.sessions WHERE id = ${sessionId}`;
  }
  return { id: userId, sessionId };
}

async function lastActivity(user: AuthenticatedUser): Promise<Date | undefined> {
  const [row] = await harness.admin<{ at: Date }[]>`
    SELECT last_activity_at AS at FROM realtime_auth.session_activity WHERE session_id = ${user.sessionId ?? null}`;
  return row?.at;
}

async function hook(user: AuthenticatedUser, claims: Record<string, unknown> = {}) {
  const event = {
    user_id: user.id,
    authentication_method: 'token_refresh',
    claims: {
      aud: 'authenticated', sub: user.id, role: 'authenticated', session_id: user.sessionId ?? '',
      exp: Math.floor(Date.now() / 1000) + 3600, ...claims,
    },
  };
  return harness.admin.begin(async (tx) => {
    await tx`SET LOCAL ROLE supabase_auth_admin`;
    const [row] = await tx<{ result: { claims?: { exp: number; session_id: string }; error?: { http_code: number; message: string } } }[]>`
      SELECT public.custom_access_token_hook(${tx.json(event)}::jsonb) AS result`;
    return row?.result;
  });
}

const read = (user: AuthenticatedUser) => gate.withAllowedIdentityRead(user, async () => 'allowed');
const denied = { status: 401, response: { code: 'SESSION_INVALIDATED' } };
const hookDenied = { error: { http_code: 401, message: 'Session expired' } };

describe('live session enforcement', () => {
  it.each([
    ['a new session without activity', { created: '1 minute' }],
    ['the idle limit without activity', { created: '59 minutes 50 seconds' }],
    ['recent activity in an older session', { created: '7 hours 59 minutes', active: '59 minutes 50 seconds' }],
  ])('allows %s', async (_name, ages) => {
    const user = await openSession(ages);
    await expect(read(user)).resolves.toBe('allowed');
    await expect(gate.evaluate(user)).resolves.toEqual({ kind: 'allow' });
    await expect(gate.isSessionActive(user)).resolves.toBe(true);
    expect((await hook(user))?.claims?.session_id).toBe(user.sessionId);
  });

  it.each([
    ['one idle hour without activity', { created: '1 hour' }],
    ['one idle hour after activity', { created: '2 hours', active: '1 hour' }],
    ['eight hours despite recent activity', { created: '8 hours', active: '1 second' }],
    ['a session without a creation time', { created: null }],
  ])('denies %s on every path', async (_name, ages) => {
    const user = await openSession(ages);
    const before = await lastActivity(user);
    await expect(read(user)).rejects.toMatchObject(denied);
    await expect(gate.withAllowedIdentityWrite(user, async () => 'allowed')).rejects.toMatchObject(denied);
    await expect(gate.evaluate(user)).resolves.toMatchObject({ kind: 'deny', status: 401 });
    await expect(gate.isSessionActive(user)).resolves.toBe(false);
    await expect(activity.remaining(user)).rejects.toMatchObject(denied);
    await expect(activity.renew(user)).rejects.toMatchObject(denied);
    await expect(hook(user)).resolves.toEqual(hookDenied);
    expect(await lastActivity(user)).toEqual(before);
  });

  it('denies another user, an unknown session and a replay after logout', async () => {
    const user = await openSession({ created: '1 minute', active: '1 second' });
    const stolen = { id: atlasManager, ...(user.sessionId ? { sessionId: user.sessionId } : {}) };
    const unknown = { id: atlasOwner, sessionId: randomUUID() };
    for (const other of [stolen, unknown]) {
      await expect(read(other)).rejects.toMatchObject(denied);
      await expect(gate.isSessionActive(other)).resolves.toBe(false);
      await expect(activity.renew(other)).rejects.toMatchObject(denied);
      await expect(hook(other)).resolves.toEqual(hookDenied);
    }
    await expect(read(user)).resolves.toBe('allowed');
    await harness.admin`DELETE FROM auth.sessions WHERE id = ${user.sessionId ?? null}`;
    await expect(read(user)).rejects.toMatchObject(denied);
    await expect(hook(user)).resolves.toEqual(hookDenied);
    expect(await lastActivity(user)).toBeUndefined();
  });

  it('checks the session inside a read-only transaction and never renews it', async () => {
    const user = await openSession({ created: '2 hours', active: '30 minutes' });
    const before = await lastActivity(user);
    const active = await harness.database.db.transaction(async (tx) => {
      const [row] = await tx.execute<{ sessionActive: boolean }>(sql`
        SELECT "sessionActive" FROM private.bootstrap_session_read(${user.id}::uuid, ${user.sessionId ?? null}::uuid, NULL, NULL)`);
      return row?.sessionActive;
    }, { accessMode: 'read only' });
    expect(active).toBe(true);
    const limits = await activity.remaining(user);
    expect(limits.idleRemainingMs).toBeGreaterThan(29 * MINUTE);
    expect(limits.idleRemainingMs).toBeLessThanOrEqual(30 * MINUTE);
    expect(limits.absoluteRemainingMs).toBeLessThanOrEqual(6 * HOUR);
    await read(user);
    await gate.withAllowedIdentityWrite(user, async () => 'allowed');
    await gate.isSessionActive(user);
    await hook(user);
    expect(await lastActivity(user)).toEqual(before);
  });

  it('does not wait for a concurrent renewal', async () => {
    const user = await openSession({ created: '2 hours', active: '30 minutes' });
    await harness.admin.begin(async (tx) => {
      await tx`SELECT 1 FROM realtime_auth.session_activity WHERE session_id = ${user.sessionId ?? null} FOR UPDATE`;
      await expect(read(user)).resolves.toBe('allowed');
    });
  });
});

describe('activity renewal', () => {
  it('creates the first activity record', async () => {
    const user = await openSession({ created: '20 minutes' });
    const remaining = await activity.renew(user);
    expect(remaining.idleRemainingMs).toBe(HOUR);
    expect(remaining.absoluteRemainingMs).toBeGreaterThan(8 * HOUR - 21 * MINUTE);
    expect(remaining.absoluteRemainingMs).toBeLessThanOrEqual(8 * HOUR - 20 * MINUTE);
  });

  it('writes only when the stored activity is at least five minutes old', async () => {
    const recent = await openSession({ created: '2 hours', active: '4 minutes 50 seconds' });
    const before = await lastActivity(recent);
    const kept = await activity.renew(recent);
    expect(await lastActivity(recent)).toEqual(before);
    expect(kept.idleRemainingMs).toBeLessThanOrEqual(55 * MINUTE + 10_000);
    expect(kept.idleRemainingMs).toBeGreaterThan(54 * MINUTE);

    const older = await openSession({ created: '2 hours', active: '5 minutes' });
    const previous = await lastActivity(older);
    const renewed = await activity.renew(older);
    expect((await lastActivity(older))?.getTime()).toBeGreaterThan(previous?.getTime() ?? Infinity);
    expect(renewed.idleRemainingMs).toBe(HOUR);
  });

  it('extends idle time without moving the eight hour limit', async () => {
    const user = await openSession({ created: '7 hours 59 minutes', active: '30 minutes' });
    const remaining = await activity.renew(user);
    expect(remaining.idleRemainingMs).toBe(HOUR);
    expect(remaining.absoluteRemainingMs).toBeLessThanOrEqual(MINUTE);
    const token = await hook(user);
    expect(token?.claims?.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 60);
  });

  it('accepts concurrent renewals from several tabs', async () => {
    for (const ages of [{ created: '20 minutes' }, { created: '2 hours', active: '30 minutes' }]) {
      const user = await openSession(ages);
      const results = await Promise.all(Array.from({ length: 6 }, () => activity.renew(user)));
      for (const result of results) expect(result.idleRemainingMs).toBeGreaterThan(HOUR - MINUTE);
    }
  });
});

describe('access token hook', () => {
  it('caps the token at the idle limit, keeps the claims and records the baseline', async () => {
    const user = await openSession({ created: '30 minutes' });
    const first = await hook(user, { custom: 'kept' });
    expect(first?.claims).toMatchObject({ sub: user.id, session_id: user.sessionId, custom: 'kept' });
    expect(first?.claims?.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 1800);
    expect(first?.claims?.exp).toBeGreaterThan(Math.floor(Date.now() / 1000) + 1780);
    const baseline = await lastActivity(user);
    const [session] = await harness.admin<{ at: Date }[]>`SELECT created_at AS at FROM auth.sessions WHERE id = ${user.sessionId ?? null}`;
    expect(baseline).toEqual(session?.at);
    await hook(user);
    expect(await lastActivity(user)).toEqual(baseline);
  });

  it('keeps a shorter provider expiry', async () => {
    const exp = Math.floor(Date.now() / 1000) + 300;
    expect((await hook(await openSession({ created: '1 minute' }), { exp }))?.claims?.exp).toBe(exp);
  });

  it('rejects a token without a session', async () => {
    await expect(hook({ id: atlasOwner })).resolves.toEqual(hookDenied);
  });
});

describe('direct database access', () => {
  const topic = `announcements:${atlas}:${atlasOwner}`;
  type Reader = Parameters<Parameters<CustomerPostgresHarness['admin']['begin']>[1]>[0];

  beforeAll(async () => {
    await harness.admin`INSERT INTO realtime_auth.announcement_channels (organization_id, auth_user_id)
      VALUES (${atlas}, ${atlasOwner}) ON CONFLICT DO NOTHING`;
    await harness.admin`INSERT INTO realtime.messages (extension, topic) VALUES ('broadcast', ${topic})`;
  });

  const as = <T>(user: AuthenticatedUser, work: (tx: Reader) => Promise<T>) => harness.admin.begin(async (tx) => {
    await tx`SET LOCAL ROLE authenticated`;
    await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: user.id, session_id: user.sessionId })}, true),
      set_config('realtime.topic', ${topic}, true)`;
    return work(tx);
  });
  const visible = (user: AuthenticatedUser) => as(user, async (tx) => ({
    sessions: (await tx`SELECT session_id FROM realtime_auth.session_activity`).length,
    channels: (await tx`SELECT topic FROM realtime_auth.announcement_channels`).length,
    messages: (await tx`SELECT topic FROM realtime.messages`).length,
  }));

  it('limits Realtime to a live session', async () => {
    const live = await openSession({ created: '2 hours', active: '30 minutes' });
    expect(await visible(live)).toEqual({ sessions: 1, channels: 1, messages: 1 });
    for (const ages of [
      { created: '2 hours', active: '1 hour' }, { created: '8 hours', active: '1 second' }, { created: '1 hour' },
    ]) {
      expect(await visible(await openSession(ages))).toEqual({ sessions: 0, channels: 0, messages: 0 });
    }
    expect(await visible({ ...live, id: atlasManager })).toEqual({ sessions: 0, channels: 0, messages: 0 });
  });

  it('allows a valid pre-hook session without creating or renewing activity', async () => {
    const user = await openSession({ created: '59 minutes' });
    expect(await visible(user)).toEqual({ sessions: 0, channels: 1, messages: 1 });
    expect((await activity.remaining(user)).idleRemainingMs).toBeLessThanOrEqual(MINUTE);
    expect(await lastActivity(user)).toBeUndefined();
    await harness.admin`DELETE FROM auth.sessions WHERE id = ${user.sessionId ?? null}`;
    expect(await visible(user)).toEqual({ sessions: 0, channels: 0, messages: 0 });
  });

  it('opens Realtime at login once the hook has run', async () => {
    const user = await openSession({ created: '1 minute' });
    await hook(user);
    expect(await visible(user)).toEqual({ sessions: 1, channels: 1, messages: 1 });
  });

  it('keeps activity and the session functions out of reach of browser roles', async () => {
    const user = await openSession({ created: '2 hours', active: '30 minutes' });
    for (const statement of [
      'UPDATE realtime_auth.session_activity SET last_activity_at = clock_timestamp()',
      'DELETE FROM realtime_auth.session_activity',
      `SELECT public.custom_access_token_hook('{}'::jsonb)`,
      `SELECT private.renew_session_activity('${user.sessionId}')`,
      'SELECT id FROM auth.sessions',
      'SELECT id FROM app.customers LIMIT 1',
    ]) {
      await expect(as(user, (tx) => tx.unsafe(statement)), statement).rejects.toMatchObject({ code: '42501' });
    }
    await expect(harness.database.withIdentity(atlasOwner, (tx) =>
      tx.execute(sql`SELECT * FROM realtime_auth.session_activity`))).rejects.toMatchObject({ cause: { code: '42501' } });
  });
});
