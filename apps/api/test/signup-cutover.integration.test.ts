import { type INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { OwnerInvitationsModule } from '../src/owner-invitations/owner-invitations.module.js';
import { CurrentAuthAccountService } from '../src/owner-invitations/current-auth-account.service.js';
import {
  customerFixture,
  expectDatabaseCode,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

// Auth identity verification is stubbed; every authorization and write uses
// the real module and gymtrack_runtime against isolated PostgreSQL in CI.
describe('grandfathered invitation cutover with restricted runtime', () => {
  let harness: CustomerPostgresHarness;
  let app: INestApplication;
  const accounts = new Map<string, string>();
  beforeAll(async () => {
    harness = await startCustomerPostgres({ observer: true });
    app = await createApp(harness.database);
  });
  async function createApp(database: DatabaseService) {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        OwnerInvitationsModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(database)
      .overrideProvider(SupabaseJwtService)
      .useValue({ verify: async (id: string) => ({ id }) })
      .overrideProvider(CurrentAuthAccountService)
      .useValue({
        getCurrentAccount: async (_bearer: string, id: string) => ({
          id,
          email: accounts.get(id),
          confirmed: true,
        }),
      })
      .compile();
    const instance = module.createNestApplication();
    await instance.init();
    return instance;
  }
  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  async function seed() {
    const org = randomUUID(),
      actor = randomUUID(),
      token = randomBytes(32).toString('base64url');
    const email = `${actor}@example.test`,
      hash = createHash('sha256').update(token).digest('hex');
    await harness.admin`INSERT INTO auth.users(id) VALUES (${actor})`;
    await harness.admin`INSERT INTO app.organizations(id,name,slug,status)
      VALUES (${org},'Legacy',${`legacy-${org}`},'provisioning')`;
    const [invite] = await harness.admin`INSERT INTO private.staff_invitations
      (organization_id,target_email,target_role,token_hash,issued_by_auth_user_id,expires_at)
      VALUES (${org},${email},'owner',${hash},${customerFixture.platformOnly},now()+interval '12 hours')
      RETURNING id,expires_at`;
    accounts.set(actor, email);
    return {
      org,
      actor,
      token,
      email,
      hash,
      invite: invite!.id as string,
      expiry: invite!.expires_at as Date,
    };
  }
  function eligibility(token: string, email: string) {
    return request(app.getHttpServer())
      .post('/staff-invitations/account-eligibility')
      .send({ token, email });
  }
  function acceptance(
    f: Awaited<ReturnType<typeof seed>>,
    actor = f.actor,
    instance = app,
  ) {
    return request(instance.getHttpServer())
      .post('/v1/staff-invitations/accept')
      .set('Authorization', `Bearer ${actor}`)
      .send({ token: f.token });
  }
  it('freezes issuance through HTTP and direct runtime without modifying any existing row', async () => {
    const f = await seed();
    const before =
      await harness.admin`SELECT * FROM private.staff_invitations WHERE id=${f.invite}`;
    await request(app.getHttpServer())
      .post(`/v1/admin/organizations/${f.org}/owner-invitations`)
      .set('Authorization', `Bearer ${customerFixture.platformOnly}`)
      .send({ email: 'replacement@example.test' })
      .expect(410);
    await expect(
      harness.database.withIdentityWrite(customerFixture.platformOnly, (tx) =>
        tx.execute(sql`
      INSERT INTO private.staff_invitations(organization_id,target_email,target_role,token_hash,issued_by_auth_user_id,expires_at)
      VALUES (${f.org},'new@example.test','owner',${'e'.repeat(64)},${customerFixture.platformOnly},now()+interval '1 day')
    `),
      ),
    ).rejects.toSatisfy((error) => {
      expectDatabaseCode(error, '42501');
      return true;
    });
    expect(
      await harness.admin`SELECT * FROM private.staff_invitations WHERE id=${f.invite}`,
    ).toEqual(before);
    // The historical unconsumed uniqueness constraint survives the cutover.
    await expect(harness.admin`INSERT INTO private.staff_invitations
      (organization_id,target_email,target_role,token_hash,issued_by_auth_user_id,expires_at)
      VALUES (${f.org},'other@example.test','owner',${'d'.repeat(64)},${customerFixture.platformOnly},now()+interval '1 day')`).rejects.toMatchObject(
      { code: '23505' },
    );
  });
  it('checks token and email without requiring an Auth account or exposing tenant facts', async () => {
    const f = await seed();
    await eligibility(f.token, f.email.toUpperCase())
      .expect(201)
      .expect({ eligible: true });
    await eligibility(f.token, 'other@example.test')
      .expect(201)
      .expect({ eligible: false });
    await eligibility('z'.repeat(43), f.email)
      .expect(201)
      .expect({ eligible: false });
    // Delete the synthetic account: a valid no-account invitee can still proceed.
    await harness.admin`DELETE FROM auth.users WHERE id=${f.actor}`;
    await eligibility(f.token, f.email).expect(201).expect({ eligible: true });
    expect(
      await harness.admin`SELECT id FROM app.staff_memberships WHERE organization_id=${f.org}`,
    ).toEqual([]);
  });
  it('accepts exactly once under competition and preserves existing expiry and foreign tenants', async () => {
    const f = await seed(),
      foreign = await seed();
    await acceptance(f, foreign.actor).expect(400);
    const [connection] = await harness.admin`SELECT inet_server_port() AS port, current_database() AS database`;
    const second = new DatabaseService(
      new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${connection!.port}/${connection!.database}`,
      }),
    );
    let other: INestApplication | undefined;
    let pending: Promise<request.Response>[] = [];
    let responses: request.Response[];
    try {
      other = await createApp(second);
      // Hold the real organization mutex until both independent HTTP transactions
      // are visibly waiting on that same advisory lock. max:1 serialization
      // would leave only one waiter and fail the bounded observation below.
      await harness.admin.begin(async (blocker) => {
        await blocker`SELECT pg_advisory_xact_lock(hashtextextended(${f.org}::uuid::text, 230026))`;
        const [session] = await blocker`SELECT pg_backend_pid() AS pid`;
        pending = [acceptance(f), acceptance(f, f.actor, other)].map((call) =>
          call.timeout({ deadline: 8000 }).then((response) => response),
        );
        // Attach rejection handlers immediately; finally drains both requests.
        void Promise.allSettled(pending);
        const deadline = Date.now() + 5000;
        let waiters: { pid: number }[] = [];
        do {
          waiters = await harness.observer!`
            SELECT DISTINCT waiting.pid
            FROM pg_locks held
            JOIN pg_locks waiting ON waiting.locktype = held.locktype
              AND waiting.database = held.database AND waiting.classid = held.classid
              AND waiting.objid = held.objid AND waiting.objsubid = held.objsubid
            JOIN pg_stat_activity activity ON activity.pid = waiting.pid
            WHERE held.pid = ${session!.pid} AND held.locktype = 'advisory'
              AND held.granted AND NOT waiting.granted
              AND activity.usename = 'gymtrack_runtime'
              AND activity.state = 'active' AND activity.xact_start IS NOT NULL`;
          if (waiters.length === 2) break;
        } while (Date.now() < deadline);
        expect(waiters).toHaveLength(2);
        expect(new Set(waiters.map((row) => row.pid)).size).toBe(2);
      });
      responses = await Promise.all(pending);
    } finally {
      // begin commits/rolls back (releasing the mutex) before draining requests.
      await Promise.allSettled(pending);
      try {
        await other?.close();
      } finally {
        await second.onModuleDestroy();
      }
    }
    expect(responses.map((r) => r.status).sort((a, b) => a - b)).toEqual([
      201, 400,
    ]);
    expect(
      await harness.admin`SELECT count(*)::int AS count FROM private.audit_events
      WHERE organization_id=${f.org} AND event_type='owner_invitation.accepted'`,
    ).toEqual([{ count: 1 }]);
    await acceptance(f).expect(400);
    await eligibility(f.token, f.email).expect(201).expect({ eligible: false });
    const [invite] =
      await harness.admin`SELECT expires_at,consumed_at,revoked_at FROM private.staff_invitations WHERE id=${f.invite}`;
    expect(invite?.expires_at).toEqual(f.expiry);
    expect(invite?.consumed_at).toBeInstanceOf(Date);
    expect(invite?.revoked_at).toBeNull();
    expect(
      await harness.admin`SELECT auth_user_id,role FROM app.staff_memberships WHERE organization_id=${f.org}`,
    ).toEqual([{ auth_user_id: f.actor, role: 'owner' }]);
    expect(
      await harness.admin`SELECT id FROM app.staff_memberships WHERE organization_id=${foreign.org}`,
    ).toEqual([]);
    expect(
      await harness.database.withIdentity(f.actor, (tx) =>
        tx.execute(
          sql`SELECT id FROM app.organizations WHERE id=${foreign.org}`,
        ),
      ),
    ).toHaveLength(0);
  });
  it('keeps Admin revocation and refuses revoked and expired links without consuming history', async () => {
    for (const state of ['revoked', 'expired']) {
      const f = await seed();
      if (state === 'revoked') {
        await request(app.getHttpServer())
          .post(`/v1/admin/owner-invitations/${f.invite}/revoke`)
          .set('Authorization', `Bearer ${customerFixture.platformOnly}`)
          .expect(201);
      } else {
        await harness.admin`UPDATE private.staff_invitations SET expires_at=now()-interval '1 second' WHERE id=${f.invite}`;
      }
      await eligibility(f.token, f.email)
        .expect(201)
        .expect({ eligible: false });
      await acceptance(f).expect(400);
      expect(
        await harness.admin`SELECT consumed_at FROM private.staff_invitations WHERE id=${f.invite}`,
      ).toEqual([{ consumed_at: null }]);
    }
  });
  it('denies Admin first-site bypass at API and SQL while preserving active-site administration', async () => {
    const f = await seed();
    await request(app.getHttpServer())
      .post(`/v1/admin/organizations/${f.org}/sites`)
      .set('Authorization', `Bearer ${customerFixture.platformOnly}`)
      .send({ name: 'Bypass' })
      .expect(409);
    await expect(
      harness.database.withIdentityWrite(customerFixture.platformOnly, (tx) =>
        tx.execute(sql`
      INSERT INTO app.sites(organization_id,name) VALUES (${f.org},'Direct bypass')
    `),
      ),
    ).rejects.toSatisfy((error) => {
      expectDatabaseCode(error, '42501');
      return true;
    });
    await harness.admin`UPDATE app.organizations SET status='active' WHERE id=${f.org}`;
    await request(app.getHttpServer())
      .post(`/v1/admin/organizations/${f.org}/sites`)
      .set('Authorization', `Bearer ${customerFixture.platformOnly}`)
      .send({ name: 'Additional site' })
      .expect(201);
  });
});
