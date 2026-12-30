import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { CredentialOnboardingService } from '../src/credentials/credential-onboarding.service.js';
import { withCustomerRead } from '../src/customer-domain/scope/customer-scope.js';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { AdminProvisioningService } from '../src/admin-provisioning/admin-provisioning.service.js';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { MeModule } from '../src/me/me.module.js';
import { DashboardOverviewModule } from '../src/dashboard-overview/dashboard-overview.module.js';
import { MeService } from '../src/me/me.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { OwnerOnboardingModule } from '../src/owner-onboarding/owner-onboarding.module.js';
import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

// Runs only in the isolated PostgreSQL job. No Auth or mail provider is involved.
describe('restricted-runtime Owner first-site command', () => {
  let harness: CustomerPostgresHarness;
  let app: INestApplication;
  let identity: { id: string; issuedAt: number; credentialGeneration: number };
  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        OwnerOnboardingModule,
        MeModule,
        DashboardOverviewModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(harness.database)
      .overrideProvider(SupabaseJwtService)
      .useValue({ verify: async () => identity })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  async function seed(state = 'completed', claimedVersion = 0, approvedVersion = 1, expired = false) {
    const actor = randomUUID(),
      org = randomUUID(),
      operation = randomUUID(),
      membership = randomUUID(),
      application = randomUUID();
    await harness.admin`INSERT INTO auth.users(id) VALUES (${actor})`;
    await harness.admin`INSERT INTO app.organizations(id,name,slug,status,timezone)
      VALUES (${org},'Onboarding',${`onboarding-${org}`},'provisioning','Africa/Casablanca')`;
    await harness.admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
      VALUES (${membership},${org},${actor},'owner')`;
    await harness.admin`INSERT INTO private.demo_requests(id,full_name,email,phone,gym_name,status,decision_version,decided_at,decided_by_auth_user_id,idempotency_key_hash,request_fingerprint)
      VALUES (${application},'Owner','owner@example.ma','+212612345678','Onboarding','approved',${approvedVersion},now(),${actor},${org.replaceAll('-', '').repeat(2)},${'a'.repeat(64)})`;
    await harness.admin`INSERT INTO private.provisioning_operations(id,application_id,claimed_decision_version,organization_id,reserved_principal_id,auth_user_id,membership_id,status,stage)
      VALUES (${operation},${application},${claimedVersion},${org},${actor},${actor},${membership},'finalized','finalized')`;
    const hoursSinceIssue = expired ? 73 : 1;
    await harness.admin`INSERT INTO private.credential_gates(auth_user_id,generation,state,organization_id,operation_id,issued_at,expires_at,invalid_before,completed_at,revoked_at)
      VALUES (${actor},1,${state},${org},${operation},now()-${hoursSinceIssue}::integer*interval '1 hour',now()+(72-${hoursSinceIssue}::integer)*interval '1 hour',now()-interval '30 minutes',${state == 'completed' ? new Date(Date.now() - 1800000) : null},${state == 'revoked' ? new Date() : null})`;
    return { actor, org, operation, membership };
  }
  async function command(
    actor: string,
    name: string | null = null,
    timezone: string | null = null,
    generation = 1,
    issuedAt = Math.floor(Date.now() / 1000),
    database = harness.database,
  ) {
    return database.withIdentityWrite(actor, async (tx) => {
      const [row] = await tx.execute<{
        result: {
          state: string;
          siteId?: string;
          timezone?: string;
          reason?: string;
        };
      }>(sql`
        SELECT private.owner_first_site(${generation}::integer,${issuedAt}::bigint,${name}::text,${timezone}::text) AS result`);
      return row.result;
    });
  }
  async function counts(org: string) {
    const [row] = await harness.admin`SELECT status,
      (SELECT count(*)::int FROM app.sites WHERE organization_id=${org}) AS sites,
      (SELECT count(*)::int FROM private.owner_first_sites WHERE organization_id=${org}) AS receipts,
      (SELECT count(*)::int FROM private.audit_events WHERE organization_id=${org}) AS audits
      FROM app.organizations WHERE id=${org}`;
    return row;
  }
  it.each(['change_required', 'completed'])(
    'keeps new provisioning principals setup-only with %s credentials at the runtime boundary',
    async (state) => {
      const f = await seed(state);
      // Give this identity existing business rows in another legitimate scope,
      // so the all-table denial cannot pass merely because onboarding is empty.
      const additionalMembership = randomUUID();
      await harness.admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
        VALUES (${additionalMembership},${customerFixture.atlas},${f.actor},'manager')`;
      await harness.admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
        VALUES (${customerFixture.atlas},${additionalMembership},${customerFixture.atlasOne})`;
      const tables = [
        'organizations',
        'sites',
        'site_assignments',
        'staff_memberships',
        'customers',
        'membership_plans',
        'memberships',
        'membership_periods',
        'payments',
        'period_settlements',
        'payment_lines',
        'payment_replacements',
        'payment_reversals',
        'cash_movements',
        'member_site_moves',
        'member_archive_events',
        'member_reminders',
        'staff_notifications',
        'organization_message_texts',
        'offers',
        'offer_plans',
        'staff_roles',
        'staff_role_permissions',
      ];
      for (const table of tables) {
        expect(
          await harness.database.withIdentity(f.actor, (tx) =>
            tx.execute(sql`SELECT 1 FROM app.${sql.raw(table)} LIMIT 1`),
          ),
        ).toHaveLength(0);
      }
      const user = {
        id: f.actor,
        credentialGeneration: 1,
        issuedAt: Math.floor(Date.now() / 1000),
      };
      const gates = new CredentialGateService(harness.database);
      expect(await gates.evaluate(user)).toMatchObject({
        kind: 'deny',
        code:
          state === 'completed'
            ? 'ORGANIZATION_SETUP_REQUIRED'
            : 'PASSWORD_CHANGE_REQUIRED',
      });
      const onboarding = new CredentialOnboardingService(
        harness.database,
        gates,
        {} as never,
        {} as never,
      );
      expect(await onboarding.getStatus(user)).toMatchObject({
        organizationStatus: 'provisioning',
        nextStep:
          state === 'completed' ? 'create_first_site' : 'change_password',
      });
      for (const organizationId of [f.org, customerFixture.atlas]) {
        await expect(
          withCustomerRead(
            harness.database,
            user,
            {
              organizationHeader: organizationId,
              resource: 'membership-plans',
            },
            async () => 'unreachable',
          ),
        ).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
      }
      expect(
        await harness.database.withIdentityWrite(f.actor, (tx) =>
          tx.execute(sql`
        UPDATE app.organizations SET name = 'must stay denied' WHERE id = ${f.org} RETURNING id
      `),
        ),
      ).toHaveLength(0);
      if (state === 'completed') {
        expect((await command(f.actor, 'Activated')).state).toBe('completed');
        expect(await gates.evaluate(user)).toEqual({ kind: 'allow' });
        expect(
          await harness.database.withIdentity(f.actor, (tx) =>
            tx.execute(sql`
          SELECT id FROM app.customers WHERE organization_id = ${customerFixture.atlas}
        `),
          ),
        ).toHaveLength(1);
        expect(
          await harness.database.withIdentity(f.actor, (tx) =>
            tx.execute(sql`
          SELECT id FROM app.organizations WHERE id = ${f.org}
        `),
          ),
        ).toHaveLength(1);
      }
    },
  );
  it('keeps the self status projection narrow and preserves established historical reads', async () => {
    const f = await seed();
    const status = (actor: string) =>
      harness.database.withIdentity(actor, async (tx) => {
        const [row] = await tx.execute<{ status: string | null }>(sql`
        SELECT private.credential_onboarding_organization_status() AS status
      `);
        return row.status;
      });
    expect(await status(f.actor)).toBe('provisioning');
    expect(await status(customerFixture.atlasOwner)).toBeNull();
    expect(await status(randomUUID())).toBeNull();
    expect(
      await harness.database.withAnonymousWrite(async (tx) => {
        const [row] = await tx.execute<{ status: string | null }>(sql`
        SELECT private.credential_onboarding_organization_status() AS status
      `);
        return row.status;
      }),
    ).toBeNull();
    await harness.admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${f.membership}`;
    expect(await status(f.actor)).toBeNull();
    const [privileges] = await harness.admin`SELECT
      has_function_privilege('gymtrack_runtime', 'private.credential_onboarding_organization_status()', 'EXECUTE') AS runtime,
      has_function_privilege('anon', 'private.credential_onboarding_organization_status()', 'EXECUTE') AS anon,
      has_function_privilege('authenticated', 'private.credential_onboarding_organization_status()', 'EXECUTE') AS authenticated,
      has_function_privilege('service_role', 'private.credential_onboarding_organization_status()', 'EXECUTE') AS service_role`;
    expect(privileges).toEqual({
      runtime: true,
      anon: false,
      authenticated: false,
      service_role: false,
    });
    const gates = new CredentialGateService(harness.database);
    // A legacy provisioning membership has no gate: do not broaden D6 to it.
    expect(
      await gates.evaluate({ id: customerFixture.provisioningOwner }),
    ).toEqual({ kind: 'allow' });
    const user = { id: customerFixture.suspendedOwner };
    expect(await gates.evaluate(user)).toEqual({ kind: 'allow' });
    expect(
      await withCustomerRead(
        harness.database,
        user,
        {
          organizationHeader: customerFixture.suspendedOrg,
          resource: 'members',
        },
        (tx) =>
          tx.execute(
            sql`SELECT id FROM app.customers WHERE organization_id = ${customerFixture.suspendedOrg}`,
          ),
      ),
    ).toHaveLength(1);
    await expect(
      withCustomerRead(
        harness.database,
        user,
        { organizationHeader: customerFixture.atlas, resource: 'members' },
        async () => 'unreachable',
      ),
    ).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
  });
  it('serves the complete guarded HTTP journey through real module and runtime transactions', async () => {
    const f = await seed();
    identity = {
      id: f.actor,
      issuedAt: Math.floor(Date.now() / 1000),
      credentialGeneration: 1,
    };
    const path = '/owner/onboarding/first-site';
    await request(app.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer synthetic')
      .expect(200)
      .expect({ state: 'ready', timezone: 'Africa/Casablanca' });
    const created = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer synthetic')
      .send({ name: 'HTTP Atlas' })
      .expect(201);
    expect(created.body).toEqual({
      state: 'completed',
      siteId: expect.any(String),
    });
    await request(app.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer synthetic')
      .expect(200)
      .expect(created.body);
    identity.issuedAt = 1;
    const stale = await request(app.getHttpServer())
      .post(path)
      .set('Authorization', 'Bearer synthetic')
      .send({ name: 'HTTP Atlas' })
      .expect(401);
    expect(stale.body.code).toBe('SESSION_INVALIDATED');
    expect(await counts(f.org)).toEqual({
      status: 'active',
      sites: 1,
      receipts: 1,
      audits: 2,
    });
  });
  it.each([
    { state: 'change_required', status: 403, code: 'PASSWORD_CHANGE_REQUIRED' },
    { state: 'change_required', expired: true, status: 403, code: 'PASSWORD_CHANGE_EXPIRED' },
    { state: 'revoked', status: 403, code: 'CREDENTIAL_REVOKED' },
    { state: 'completed', staleGeneration: true, status: 401, code: 'SESSION_INVALIDATED' },
    { state: 'completed', staleCutoff: true, status: 401, code: 'SESSION_INVALIDATED' },
    { state: 'completed', status: 403, code: 'ORGANIZATION_SETUP_REQUIRED' },
    { state: 'completed', databaseFailure: true, status: 503, code: 'CREDENTIAL_STATUS_UNAVAILABLE' },
  ])('rejects $code on both hot reads before any business reads', async (scenario) => {
    const f = await seed(scenario.state, 0, 1, scenario.expired);
    identity = {
      id: f.actor,
      issuedAt: Math.floor(Date.now() / 1000) - (scenario.staleCutoff ? 3600 : 0),
      credentialGeneration: scenario.staleGeneration ? 0 : 1,
    };

    const withIdentity = harness.database.withIdentity.bind(harness.database);
    const execute = vi.fn();
    const select = vi.fn();
    const observed = vi.spyOn(harness.database, 'withIdentity').mockImplementation(
      (userId, work) => withIdentity(userId, async (tx) => {
        const originalExecute = tx.execute.bind(tx);
        const query = vi.spyOn(tx, 'execute').mockImplementation((statement) => {
          execute();
          return originalExecute(scenario.databaseFailure ? sql`SELECT 1 / 0` : statement);
        });
        const projection = vi.spyOn(tx, 'select').mockImplementation(select);
        try {
          return await work(tx);
        } finally {
          query.mockRestore();
          projection.mockRestore();
        }
      }),
    );
    try {
      for (const path of ['/v1/me/context', '/dashboard-overview']) {
        observed.mockClear();
        execute.mockClear();
        const response = await request(app.getHttpServer())
          .get(path)
          .set('authorization', 'Bearer synthetic')
          .set('x-organization-id', f.org)
          .expect(scenario.status);
        expect(response.body).toMatchObject({ code: scenario.code });
        expect(observed).toHaveBeenCalledOnce();
        expect(execute).toHaveBeenCalledOnce();
        expect(select).not.toHaveBeenCalled();
      }
    } finally {
      observed.mockRestore();
    }
  });

  it('preserves Admin site creation and zero-site Manager context', async () => {
    const admin = new AdminProvisioningService(
      harness.database,
      new AdminAuditService(),
      new PlatformAdminService(),
    );
    const site = await admin.createSite(
      { id: customerFixture.platformOnly },
      customerFixture.atlas,
      { name: 'Admin addition' },
    );
    expect(site).toMatchObject({
      organizationId: customerFixture.atlas,
      name: 'Admin addition',
      timezone: 'Africa/Casablanca',
    });
    const me = new MeService(new CredentialGateService(harness.database));
    const manager = await me.getContext({
      id: customerFixture.zeroSiteManager,
    });
    expect(manager.organizations).toEqual([
      {
        cashPinRequired: false,
        hasCashPin: false,
        id: customerFixture.atlas,
        name: 'Atlas',
        role: 'manager',
        status: 'active',
        sites: [],
      },
    ]);
    const f = await seed();
    const user = { id: f.actor, credentialGeneration: 1, issuedAt: Math.floor(Date.now() / 1000) };
    await expect(me.getContext(user)).rejects.toMatchObject({
      response: { code: 'ORGANIZATION_SETUP_REQUIRED' },
    });
    const created = await command(f.actor, 'Atlas');
    identity = user;
    const withIdentity = vi.spyOn(harness.database, 'withIdentity');
    const response = await request(app.getHttpServer())
      .get('/v1/me/context')
      .set('authorization', 'Bearer synthetic')
      .expect(200);
    expect(withIdentity).toHaveBeenCalledOnce();
    withIdentity.mockRestore();
    expect(response.body.organizations).toEqual([
      {
        id: f.org,
        name: 'Onboarding',
        role: 'owner',
        status: 'active',
        sites: [
          { id: created.siteId, name: 'Atlas', timezone: 'Africa/Casablanca' },
        ],
        cashPinRequired: false,
        hasCashPin: false,
      },
    ]);
  });
  it('creates the inherited timezone site and activates once despite concurrent replay', async () => {
    const f = await seed();
    expect(await command(f.actor)).toEqual({
      state: 'ready',
      timezone: 'Africa/Casablanca',
    });

    const second = new DatabaseService(
      new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}`,
      }),
    );
    // Independent pools exercise the database mutex rather than max:1's queue.
    let outcomes;
    try {
      outcomes = await Promise.all([
        command(f.actor, 'Atlas'),
        command(
          f.actor,
          'Atlas',
          null,
          1,
          Math.floor(Date.now() / 1000),
          second,
        ),
      ]);
    } finally {
      await second.onModuleDestroy();
    }
    expect(outcomes[0]).toEqual({
      state: 'completed',
      siteId: expect.any(String),
    });
    expect(outcomes).toEqual([outcomes[0], outcomes[0]]);
    expect(await command(f.actor)).toEqual(outcomes[0]);
    expect(await command(f.actor, 'Different')).toEqual({
      state: 'blocked',
      reason: 'already_completed',
    });
    expect(await counts(f.org)).toEqual({
      status: 'active',
      sites: 1,
      receipts: 1,
      audits: 2,
    });
    const [site] =
      await harness.admin`SELECT name,timezone FROM app.sites WHERE organization_id=${f.org}`;
    expect(site).toEqual({ name: 'Atlas', timezone: 'Africa/Casablanca' });
    const events =
      await harness.admin`SELECT event_type,actor_auth_user_id FROM private.audit_events WHERE organization_id=${f.org} ORDER BY event_type`;
    expect([...events]).toEqual([
      { event_type: 'organization.activated', actor_auth_user_id: f.actor },
      { event_type: 'site.created', actor_auth_user_id: f.actor },
    ]);
  });
  it('accepts a valid override and rejects an invalid timezone without partial writes', async () => {
    const f = await seed();
    expect(await command(f.actor, 'Atlas', 'Mars/Olympus')).toEqual({
      state: 'invalid',
    });
    expect(await counts(f.org)).toEqual({
      status: 'provisioning',
      sites: 0,
      receipts: 0,
      audits: 0,
    });
    await command(f.actor, 'Atlas', 'Europe/Paris');
    const [site] =
      await harness.admin`SELECT timezone FROM app.sites WHERE organization_id=${f.org}`;
    expect(site.timezone).toBe('Europe/Paris');
  });
  it('denies foreign identities and stale generation/session claims', async () => {
    const f = await seed(),
      other = await seed();
    expect(await command(randomUUID(), 'Atlas')).toEqual({ state: 'denied' });
    for (const actor of [
      customerFixture.platformOnly,
      customerFixture.provisioningOwner,
      customerFixture.atlasOwner,
      customerFixture.zeroSiteManager,
    ]) {
      expect(await command(actor, 'Atlas')).toEqual({ state: 'denied' });
    }
    expect(await command(f.actor, 'Atlas', null, 2)).toEqual({
      state: 'denied',
    });
    expect(await command(f.actor, 'Atlas', null, 1, 1)).toEqual({
      state: 'denied',
    });
    await command(other.actor, 'Other');
    expect(await counts(f.org)).toEqual({
      status: 'provisioning',
      sites: 0,
      receipts: 0,
      audits: 0,
    });
    // Even the completed Owner has no direct receipt/provenance or general site write grant.
    await expect(
      harness.database.withIdentityWrite(f.actor, (tx) =>
        tx.execute(sql`SELECT * FROM private.owner_first_sites`),
      ),
    ).rejects.toThrow();
    await expect(
      harness.database.withIdentityWrite(f.actor, (tx) =>
        tx.execute(
          sql`INSERT INTO app.sites(organization_id,name,timezone) VALUES (${f.org},'Bypass','UTC')`,
        ),
      ),
    ).rejects.toThrow();
  });
  it.each([[1, 1], [0, 2], [2, 1]])('denies unrelated approval versions (claimed %s, approved %s)', async (claimed, approved) => {
    const f = await seed('completed', claimed, approved);
    expect(await command(f.actor, 'Denied')).toEqual({ state: 'denied' });
    expect(await counts(f.org)).toEqual({ status: 'provisioning', sites: 0, receipts: 0, audits: 0 });
  });
  it('blocks held provenance and existing sites without activating', async () => {
    const f = await seed();
    await harness.admin`UPDATE private.provisioning_operations SET status='held',held_at=now() WHERE id=${f.operation}`;
    expect(await command(f.actor, 'Atlas')).toEqual({
      state: 'blocked',
      reason: 'hold',
    });
    expect(await counts(f.org)).toEqual({
      status: 'provisioning',
      sites: 0,
      receipts: 0,
      audits: 0,
    });
    const other = await seed();
    await harness.admin`INSERT INTO app.sites(organization_id,name,timezone) VALUES (${other.org},'Existing','UTC')`;
    expect(await command(other.actor, 'Atlas')).toEqual({
      state: 'blocked',
      reason: 'site_exists',
    });
    expect(await counts(other.org)).toEqual({
      status: 'provisioning',
      sites: 1,
      receipts: 0,
      audits: 0,
    });
  });
  it('denies suspended organizations and revoked Owners', async () => {
    const suspended = await seed();
    await harness.admin`UPDATE app.organizations SET status='suspended' WHERE id=${suspended.org}`;
    expect(await command(suspended.actor, 'Atlas')).toEqual({
      state: 'denied',
    });
    const revoked = await seed();
    await harness.admin`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${revoked.membership}`;
    expect(await command(revoked.actor, 'Atlas')).toEqual({ state: 'denied' });
  });
  it('enforces a single active Owner and requires the current Owner and completed credential gate', async () => {
    const f = await seed(),
      second = randomUUID();
    await harness.admin`INSERT INTO auth.users(id) VALUES (${second})`;
    await expect(
      harness.admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES (${f.org},${second},'owner')`,
    ).rejects.toMatchObject({
      code: '23505',
      constraint_name: 'staff_memberships_single_active_owner_uidx',
    });
    const owners =
      await harness.admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id=${f.org} AND role='owner' AND revoked_at IS NULL`;
    expect(owners[0].count).toBe(1);
    expect(await command(second, 'Atlas')).toEqual({ state: 'denied' });
    expect(await counts(f.org)).toEqual({
      status: 'provisioning',
      sites: 0,
      receipts: 0,
      audits: 0,
    });
    expect(await command(f.actor)).toEqual({
      state: 'ready',
      timezone: 'Africa/Casablanca',
    });
    expect((await command(f.actor, 'Atlas')).state).toBe('completed');
    expect(await counts(f.org)).toEqual({
      status: 'active',
      sites: 1,
      receipts: 1,
      audits: 2,
    });
    const zero = await seed();
    await harness.admin`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${zero.membership}`;
    const remaining =
      await harness.admin`SELECT count(*)::int AS count FROM app.staff_memberships
      WHERE organization_id=${zero.org} AND role='owner' AND revoked_at IS NULL`;
    expect(remaining[0].count).toBe(0);
    expect(await command(zero.actor, 'Atlas')).toEqual({ state: 'denied' });
    expect(await counts(zero.org)).toEqual({
      status: 'provisioning',
      sites: 0,
      receipts: 0,
      audits: 0,
    });
    // One active Owner is insufficient when the provenance Owner was revoked.
    await harness.admin`INSERT INTO app.staff_memberships(organization_id,auth_user_id,role) VALUES (${zero.org},${second},'owner')`;
    expect(await command(zero.actor, 'Atlas')).toEqual({ state: 'denied' });
    expect(await counts(zero.org)).toEqual({
      status: 'provisioning',
      sites: 0,
      receipts: 0,
      audits: 0,
    });
    for (const state of ['change_required', 'revoked']) {
      const gated = await seed(state);
      expect(await command(gated.actor, 'Atlas')).toEqual({ state: 'denied' });
      expect(await counts(gated.org)).toEqual({
        status: 'provisioning',
        sites: 0,
        receipts: 0,
        audits: 0,
      });
    }
  });
  it('rolls back site, receipt, activation and audits together, then permits retry', async () => {
    const f = await seed();
    await harness.admin.unsafe(
      `CREATE FUNCTION private.fail_first_site_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.organization_id='${f.org}'::uuid AND NEW.event_type='organization.activated' THEN RAISE EXCEPTION 'injected audit failure'; END IF; RETURN NEW; END $$`,
    );
    await harness.admin.unsafe(
      'CREATE TRIGGER fail_first_site_audit BEFORE INSERT ON private.audit_events FOR EACH ROW EXECUTE FUNCTION private.fail_first_site_audit()',
    );
    try {
      await expect(command(f.actor, 'Atlas')).rejects.toThrow();
      expect(await counts(f.org)).toEqual({
        status: 'provisioning',
        sites: 0,
        receipts: 0,
        audits: 0,
      });
    } finally {
      await harness.admin.unsafe(
        'DROP TRIGGER fail_first_site_audit ON private.audit_events',
      );
      await harness.admin.unsafe(
        'DROP FUNCTION private.fail_first_site_audit()',
      );
    }
    expect((await command(f.actor, 'Atlas')).state).toBe('completed');
    expect(await counts(f.org)).toEqual({
      status: 'active',
      sites: 1,
      receipts: 1,
      audits: 2,
    });
  });
});
