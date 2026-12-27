import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { customerFixture, startCustomerPostgres } from './support/customer-postgres-harness.js';

describe('server-side session expiry', () => {
  it('limits API activity, token refresh, direct Realtime access, and replay per session', async () => {
    const harness = await startCustomerPostgres({ isolation: 'cluster', runtimeConnections: 2 });
    const userId = customerFixture.atlasOwner;
    const organizationId = customerFixture.atlas;
    const activeSessionId = randomUUID();
    const idleSessionId = randomUUID();
    const oldSessionId = randomUUID();
    const idleBoundarySessionId = randomUUID();
    const absoluteBoundarySessionId = randomUUID();
    const untouchedSessionId = randomUUID();
    const otherUserSessionId = randomUUID();
    const otherUserId = randomUUID();
    try {
      await harness.admin`INSERT INTO auth.users (id) VALUES (${otherUserId})`;
      await harness.admin`INSERT INTO auth.sessions (id, user_id, created_at) VALUES
        (${activeSessionId}, ${userId}, clock_timestamp() - interval '59 minutes'),
        (${idleSessionId}, ${userId}, clock_timestamp() - interval '2 hours'),
        (${idleBoundarySessionId}, ${userId}, clock_timestamp() - interval '2 hours'),
        (${absoluteBoundarySessionId}, ${userId}, clock_timestamp() - interval '7 hours 59 minutes'),
        (${untouchedSessionId}, ${userId}, clock_timestamp() - interval '30 minutes'),
        (${oldSessionId}, ${userId}, clock_timestamp() - interval '8 hours'),
        (${otherUserSessionId}, ${otherUserId}, clock_timestamp() - interval '10 minutes')`;

      const touch = async (actor: string, sessionId: string) => harness.database.withIdentityWrite(actor, async (tx) => {
        const [row] = await tx.execute<{ active: boolean }>(sql`
          SELECT private.accept_session_activity(${sessionId}::uuid) AS active
        `);
        return row?.active === true;
      });
      expect(await Promise.all([touch(userId, activeSessionId), touch(userId, activeSessionId)])).toEqual([true, true]);
      expect(await touch(userId, otherUserSessionId)).toBe(false);

      const refreshed = await harness.admin<{ last_activity_at: Date }[]>`
        SELECT last_activity_at FROM realtime_auth.session_activity WHERE session_id = ${activeSessionId}
      `;
      const hook = async (actor: string, sessionId: string) => harness.admin`
        SELECT public.custom_access_token_hook(${harness.admin.json({
          user_id: actor,
          claims: { aud: 'authenticated', sub: actor, role: 'authenticated', session_id: sessionId,
            exp: Math.floor(Date.now() / 1000) + 3600 },
          authentication_method: 'token_refresh',
        })}::jsonb) AS event
      `;
      const [hookResult] = await hook(userId, activeSessionId);
      expect(hookResult?.event?.claims).toMatchObject({
        aud: 'authenticated', sub: userId, role: 'authenticated', session_id: activeSessionId,
      });
      expect(hookResult?.event?.claims?.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 3600);
      const afterRefresh = await harness.admin<{ last_activity_at: Date }[]>`
        SELECT last_activity_at FROM realtime_auth.session_activity WHERE session_id = ${activeSessionId}
      `;
      expect(afterRefresh[0]?.last_activity_at).toEqual(refreshed[0]?.last_activity_at);
      expect(await touch(userId, absoluteBoundarySessionId)).toBe(true);
      const [absoluteHookResult] = await hook(userId, absoluteBoundarySessionId);
      expect(absoluteHookResult?.event?.claims?.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 60);
      const [untouchedHookResult] = await hook(userId, untouchedSessionId);
      expect(untouchedHookResult?.event?.claims?.exp).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 1800);
      await expect(hook(userId, otherUserSessionId)).rejects.toMatchObject({ code: '28000' });

      await harness.admin`
        INSERT INTO realtime_auth.session_activity (session_id, auth_user_id, session_created_at, last_activity_at)
        SELECT ${idleSessionId}, user_id, created_at, created_at + interval '30 minutes'
        FROM auth.sessions WHERE id = ${idleSessionId}
      `;
      await harness.admin`
        INSERT INTO realtime_auth.session_activity (session_id, auth_user_id, session_created_at, last_activity_at)
        SELECT ${oldSessionId}, user_id, created_at, clock_timestamp() - interval '1 minute'
        FROM auth.sessions WHERE id = ${oldSessionId}
      `;
      await expect(hook(userId, idleSessionId)).rejects.toMatchObject({ code: '28000' });
      await expect(hook(userId, oldSessionId)).rejects.toMatchObject({ code: '28000' });
      expect(await touch(userId, idleSessionId)).toBe(false);
      expect(await touch(userId, oldSessionId)).toBe(false);

      await harness.admin`
        INSERT INTO realtime_auth.session_activity (session_id, auth_user_id, session_created_at, last_activity_at)
        SELECT ${idleBoundarySessionId}, user_id, created_at, clock_timestamp() - interval '59 minutes'
        FROM auth.sessions WHERE id = ${idleBoundarySessionId}
      `;
      expect(await touch(userId, idleBoundarySessionId)).toBe(true);
      await harness.admin`UPDATE realtime_auth.session_activity
        SET last_activity_at = clock_timestamp() - interval '1 hour'
        WHERE session_id = ${idleBoundarySessionId}`;
      await expect(hook(userId, idleBoundarySessionId)).rejects.toMatchObject({ code: '28000' });
      expect(await touch(userId, idleBoundarySessionId)).toBe(false);

      const topic = `announcements:${organizationId}:${userId}`;
      await harness.admin`INSERT INTO realtime_auth.announcement_channels (organization_id, auth_user_id)
        VALUES (${organizationId}, ${userId})`;
      await harness.admin`INSERT INTO realtime.messages (extension, topic) VALUES ('broadcast', ${topic})`;
      const activityRead = (sessionId: string) => harness.admin.begin(async (tx) => {
        await tx`SET LOCAL ROLE authenticated`;
        await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, session_id: sessionId })}, true)`;
        return tx<{ session_id: string }[]>`SELECT session_id FROM realtime_auth.session_activity`;
      });
      const channelRead = (sessionId: string) => harness.admin.begin(async (tx) => {
        await tx`SET LOCAL ROLE authenticated`;
        await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, session_id: sessionId })}, true)`;
        return tx<{ topic: string }[]>`SELECT topic FROM realtime_auth.announcement_channels`;
      });
      const realtimeRead = (sessionId: string) => harness.admin.begin(async (tx) => {
        await tx`SET LOCAL ROLE authenticated`;
        await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, session_id: sessionId })}, true)`;
        await tx`SELECT set_config('gymtrack.realtime_topic', ${topic}, true)`;
        return tx<{ topic: string }[]>`SELECT topic FROM realtime.messages`;
      });
      expect(await activityRead(activeSessionId)).toEqual([{ session_id: activeSessionId }]);
      expect(await activityRead(idleSessionId)).toEqual([]);
      expect(await channelRead(activeSessionId)).toEqual([{ topic }]);
      expect(await channelRead(idleSessionId)).toEqual([]);
      expect(await realtimeRead(activeSessionId)).toEqual([{ topic }]);
      expect(await realtimeRead(idleSessionId)).toEqual([]);

      await expect(harness.admin.begin(async (tx) => {
        await tx`SET LOCAL ROLE authenticated`;
        await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, session_id: activeSessionId })}, true)`;
        await tx`UPDATE realtime_auth.session_activity SET last_activity_at = clock_timestamp()`;
      })).rejects.toMatchObject({ code: '42501' });
      await expect(harness.admin.begin(async (tx) => {
        await tx`SET LOCAL ROLE authenticated`;
        await tx`SELECT set_config('request.jwt.claims', ${JSON.stringify({ sub: userId, session_id: activeSessionId })}, true)`;
        await tx`SELECT id FROM app.customers LIMIT 1`;
      })).rejects.toMatchObject({ code: '42501' });
    } finally {
      await harness.close();
    }
  });
});
