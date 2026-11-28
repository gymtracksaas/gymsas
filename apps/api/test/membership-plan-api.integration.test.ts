import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import request from 'supertest';

import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { MembershipPlansController } from '../src/membership-plans/membership-plans.controller.js';
import { MembershipPlansReadService } from '../src/membership-plans/membership-plans-read.service.js';
import { MembershipPlansWriteService } from '../src/membership-plans/membership-plans-write.service.js';

import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const {
  atlas,
  atlasOne,
  rif,
  suspendedOrg,
  atlasOwner,
} = customerFixture;

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
let app: INestApplication;

const jwtUsers: Record<string, string> = {
  owner: id(11),
  manager: id(12),
  zeroSiteManager: id(13),
  platformOnly: id(14),
  revokedManager: id(15),
  suspendedOwner: id(16),
  provisioningOwner: id(17),
  dualManager: id(10),
  noStaff: id(19),
};

const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

const validationErrorBody = {
  statusCode: 400,
  error: 'Bad Request',
  code: 'VALIDATION_ERROR',
  message: 'Invalid request',
};

const forbiddenBody = {
  statusCode: 403,
  error: 'Forbidden',
  code: 'FORBIDDEN',
  message: 'Access denied',
};

const notFoundBody = {
  statusCode: 404,
  error: 'Not Found',
  code: 'NOT_FOUND',
  message: 'Resource not found',
};

const api = (token = 'owner', organizationId = atlas) => ({
  get: (path: string) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', organizationId),

  post: (path: string) =>
    request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', organizationId),

  patch: (path: string) =>
    request(app.getHttpServer())
      .patch(path)
      .set('Authorization', `Bearer ${token}`)
      .set('X-Organization-Id', organizationId),
});

async function seedPlanFixtures(
  adminClient: CustomerPostgresHarness['admin'],
): Promise<void> {
  await adminClient.unsafe(`
    UPDATE app.membership_plans
    SET created_at = '2026-01-01T00:00:00Z'
    WHERE organization_id = '00000000-0000-4000-8000-000000000001'
  `);

  await adminClient.unsafe(`
    INSERT INTO app.membership_plans(
      id,
      organization_id,
      name,
      description,
      duration_months,
      price,
      currency,
      is_active,
      created_at
    )
    VALUES
      (
        '00000000-0000-4000-8000-000000000063',
        '00000000-0000-4000-8000-000000000001',
        'Atlas Annual',
        'Annual plan',
        12,
        2400.00,
        'MAD',
        true,
        '2026-02-01T00:00:00Z'
      ),
      (
        '00000000-0000-4000-8000-000000000064',
        '00000000-0000-4000-8000-000000000001',
        'Percent%Plan',
        NULL,
        1,
        100.00,
        'MAD',
        true,
        '2026-03-01T00:00:00Z'
      ),
      (
        '00000000-0000-4000-8000-000000000065',
        '00000000-0000-4000-8000-000000000001',
        'Under_score',
        NULL,
        1,
        110.00,
        'MAD',
        true,
        '2026-04-01T00:00:00Z'
      ),
      (
        '00000000-0000-4000-8000-000000000066',
        '00000000-0000-4000-8000-000000000001',
        'Inactive Plan',
        NULL,
        3,
        500.00,
        'MAD',
        false,
        '2026-05-01T00:00:00Z'
      )
  `);
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  database = harness.database;

  await seedPlanFixtures(admin);

  const module = await Test.createTestingModule({
    controllers: [MembershipPlansController],
    providers: [
      SupabaseJwtGuard,
      realCredentialGateProvider(database),
      {
        provide: SupabaseJwtService,
        useValue: { verify: verifyJwt },
      },
      {
        provide: MembershipPlansReadService,
        useValue: new MembershipPlansReadService(database),
      },
      {
        provide: MembershipPlansWriteService,
        useValue: new MembershipPlansWriteService(database),
      },
    ],
  }).compile();

  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('Membership Plans HTTP API through restricted PostgreSQL role', () => {
  it('uses the restricted gymtrack_runtime database role', async () => {
    const roles = await database.db.execute(
      sql.raw('SELECT current_user, session_user'),
    );

    expect(roles[0]).toMatchObject({
      current_user: 'gymtrack_runtime',
      session_user: 'gymtrack_runtime',
    });
  });

  it('allows Owner and Manager reads including zero-site Manager', async () => {
    const owner = await api().get('/membership-plans').expect(200);

    expect(owner.body.items.length).toBeGreaterThan(0);
    expect(
      owner.body.items.every(
        (item: { organizationId: string }) =>
          item.organizationId === atlas,
      ),
    ).toBe(true);

    const manager = await api('manager')
      .get('/membership-plans')
      .expect(200);

    expect(manager.body.items.length).toBeGreaterThan(0);

    const zeroSite = await api('zeroSiteManager')
      .get('/membership-plans')
      .expect(200);

    expect(zeroSite.body.items.length).toBeGreaterThan(0);
  });

  it('isolates plans by selected organization for a dual-org user', async () => {
    const atlasPlans = await api('dualManager', atlas)
      .get('/membership-plans')
      .expect(200);

    expect(
      atlasPlans.body.items.every(
        (item: { organizationId: string }) =>
          item.organizationId === atlas,
      ),
    ).toBe(true);

    const rifPlans = await api('dualManager', rif)
      .get('/membership-plans')
      .expect(200);

    expect(
      rifPlans.body.items.every(
        (item: { organizationId: string }) =>
          item.organizationId === rif,
      ),
    ).toBe(true);
  });

 it('rejects Platform Admin only, revoked staff and no-staff identities', async () => {
  const platformOnly = await api('platformOnly')
    .get('/membership-plans')
    .expect(403);

  const revokedManager = await api('revokedManager')
    .get('/membership-plans')
    .expect(403);

  const noStaff = await api('noStaff')
    .get('/membership-plans')
    .expect(403);

  expect(platformOnly.body).toEqual(forbiddenBody);
  expect(revokedManager.body).toEqual(forbiddenBody);
  expect(noStaff.body).toEqual(forbiddenBody);
});

  it('searches case-insensitive plan prefixes and treats SQL wildcard characters literally', async () => {
    const normal = await api()
      .get('/membership-plans?q=aTlAs%20Ann')
      .expect(200);

    expect(
      normal.body.items.map((item: { id: string }) => item.id),
    ).toContain(id(63));

    for (const term of ['Annual', '%25', '%5F']) {
      const middleOfName = await api().get('/membership-plans?q=' + term).expect(200);
      expect(middleOfName.body.items).toEqual([]);
    }

    const percent = await api()
      .get('/membership-plans?q=Percent%25')
      .expect(200);

    expect(
      percent.body.items.map((item: { id: string }) => item.id),
    ).toEqual([id(64)]);

    const underscore = await api()
      .get('/membership-plans?q=Under%5F')
      .expect(200);

    expect(
      underscore.body.items.map((item: { id: string }) => item.id),
    ).toEqual([id(65)]);
  });

  it('filters by isActive and includes both states when omitted', async () => {
    const active = await api()
      .get('/membership-plans?isActive=true')
      .expect(200);

    expect(
      active.body.items.every(
        (item: { isActive: boolean }) => item.isActive === true,
      ),
    ).toBe(true);

    const inactive = await api()
      .get('/membership-plans?isActive=false')
      .expect(200);

    expect(
      inactive.body.items.every(
        (item: { isActive: boolean }) => item.isActive === false,
      ),
    ).toBe(true);

    expect(
      inactive.body.items.map((item: { id: string }) => item.id),
    ).toContain(id(66));

    const all = await api()
      .get('/membership-plans')
      .expect(200);

    expect(
      all.body.items.some(
        (item: { isActive: boolean }) => item.isActive === false,
      ),
    ).toBe(true);

    expect(
      all.body.items.some(
        (item: { isActive: boolean }) => item.isActive === true,
      ),
    ).toBe(true);
  });

  it('validates query keys, repeated values and pagination bounds', async () => {
    const invalidQueries = [
      'isActive=true&isActive=false',
      'q=one&q=two',
      'unknown=value',
      'limit=0',
      'limit=101',
      'offset=-1',
      'offset=100001',
      'isActive=TRUE',
      'isActive=1',
    ];

    for (const query of invalidQueries) {
      const response = await api()
        .get(`/membership-plans?${query}`)
        .expect(400);

      expect(response.body).toEqual(validationErrorBody);
    }
  });

  it('returns stable ordering, pagination and hasMore without total', async () => {
    const firstPage = await api()
      .get('/membership-plans?limit=2&offset=0')
      .expect(200);

    expect(firstPage.body.limit).toBe(2);
    expect(firstPage.body.offset).toBe(0);
    expect(firstPage.body.hasMore).toBe(true);
    expect(Object.hasOwn(firstPage.body, 'total')).toBe(false);

    const all = await api()
      .get('/membership-plans?limit=100')
      .expect(200);

    const ids = all.body.items.map(
      (item: { id: string }) => item.id,
    );

    const seeded = ids.filter((planId: string) =>
      [id(60), id(63), id(64), id(65), id(66)].includes(planId),
    );

    expect(seeded).toEqual([
      id(66),
      id(65),
      id(64),
      id(63),
      id(60),
    ]);

    const exhausted = await api()
      .get('/membership-plans?limit=1&offset=100000')
      .expect(200);

    expect(exhausted.body).toEqual({
      items: [],
      limit: 1,
      offset: 100000,
      hasMore: false,
    });
  });

  it('returns detail for readable plans and generic 404 for foreign or missing plans', async () => {
    const detail = await api()
      .get(`/membership-plans/${id(60)}`)
      .expect(200)
      .expect('Cache-Control', 'private, no-store');

    expect(detail.body).toMatchObject({
      id: id(60),
      organizationId: atlas,
      name: 'Atlas Monthly',
      durationMonths: 1,
      price: '250.00',
      currency: 'MAD',
      isActive: true,
    });

    expect(typeof detail.body.price).toBe('string');

    const inactive = await api()
      .get(`/membership-plans/${id(66)}`)
      .expect(200);

    expect(inactive.body.isActive).toBe(false);

    const foreign = await api()
      .get(`/membership-plans/${id(61)}`)
      .expect(404);

    const missing = await api()
      .get(`/membership-plans/${id(999)}`)
      .expect(404);

    expect(foreign.body).toEqual(missing.body);
    expect(missing.body).toEqual(notFoundBody);
  });

  it('rejects malformed plan IDs', async () => {
    const response = await api()
      .get('/membership-plans/not-a-uuid')
      .expect(400);

    expect(response.body).toEqual(validationErrorBody);
  });

  it('allows Owner to create a plan with defaults', async () => {
    const response = await api()
      .post('/membership-plans')
      .send({
        name: '  Quarterly  ',
        durationMonths: 3,
        price: '700.00',
      })
      .expect(201)
      .expect('Cache-Control', 'private, no-store');

    expect(response.body).toMatchObject({
      organizationId: atlas,
      name: 'Quarterly',
      description: null,
      durationMonths: 3,
      price: '700.00',
      currency: 'MAD',
      isActive: true,
    });

    expect(typeof response.body.price).toBe('string');
    expect(typeof response.body.createdAt).toBe('string');
    expect(typeof response.body.updatedAt).toBe('string');
  });

  it('denies Manager plan mutations', async () => {
    const create = await api('manager')
      .post('/membership-plans')
      .send({
        name: 'Denied',
        durationMonths: 1,
        price: '100.00',
      })
      .expect(403);

    expect(create.body).toEqual(forbiddenBody);

    const patch = await api('manager')
      .patch(`/membership-plans/${id(60)}`)
      .send({
        name: 'Denied Update',
      })
      .expect(403);

    expect(patch.body).toEqual(forbiddenBody);
  });

  it('denies writes for suspended and provisioning organizations', async () => {
    const suspended = await api('suspendedOwner', suspendedOrg)
      .post('/membership-plans')
      .send({
        name: 'Suspended Write',
        durationMonths: 1,
        price: '100.00',
      })
      .expect(409);

    expect(suspended.body.code).toBe('ORGANIZATION_NOT_ACTIVE');

    const provisioning = await api('provisioningOwner', id(4))
      .post('/membership-plans')
      .send({
        name: 'Provisioning Write',
        durationMonths: 1,
        price: '100.00',
      })
      .expect(409);

    expect(provisioning.body.code).toBe(
      'ORGANIZATION_NOT_ACTIVE',
    );
  });

  it('allows suspended reads', async () => {
    const response = await api('suspendedOwner', suspendedOrg)
      .get('/membership-plans')
      .expect(200);

    expect(
      response.body.items.map(
        (item: { id: string }) => item.id,
      ),
    ).toContain(id(62));
  });

  it('validates POST payload boundaries and rejects unknown fields', async () => {
    const invalidBodies: Record<string, unknown>[] = [
      {
        name: 'Missing price',
        durationMonths: 1,
      },
      {
        name: 'Missing duration',
        price: '100.00',
      },
      {
        name: ' ',
        durationMonths: 1,
        price: '100.00',
      },
      {
        name: 'Bad duration',
        durationMonths: 0,
        price: '100.00',
      },
      {
        name: 'Bad duration',
        durationMonths: -1,
        price: '100.00',
      },
      {
        name: 'Bad duration',
        durationMonths: 1.5,
        price: '100.00',
      },
      {
        name: 'Bad duration',
        durationMonths: 2147483648,
        price: '100.00',
      },
      {
        name: 'Numeric price',
        durationMonths: 1,
        price: 100,
      },
      {
        name: 'No decimals',
        durationMonths: 1,
        price: '100',
      },
      {
        name: 'One decimal',
        durationMonths: 1,
        price: '100.0',
      },
      {
        name: 'Extra precision',
        durationMonths: 1,
        price: '100.000',
      },
      {
        name: 'Scientific',
        durationMonths: 1,
        price: '1e2',
      },
      {
        name: 'Negative',
        durationMonths: 1,
        price: '-1.00',
      },
      {
        name: 'Too large',
        durationMonths: 1,
        price: '10000000000.00',
      },
      {
        name: 'Lowercase currency',
        durationMonths: 1,
        price: '100.00',
        currency: 'mad',
      },
      {
        name: 'Long currency',
        durationMonths: 1,
        price: '100.00',
        currency: 'EURO',
      },
      {
        name: 'Unknown',
        durationMonths: 1,
        price: '100.00',
        unknown: true,
      },
      {
        name: 'Tenant injection',
        durationMonths: 1,
        price: '100.00',
        organizationId: rif,
      },
      {
        name: 'Generated field',
        durationMonths: 1,
        price: '100.00',
        id: id(500),
      },
    ];

    for (const body of invalidBodies) {
      const response = await api()
        .post('/membership-plans')
        .send(body)
        .expect(400);

      expect(response.body).toEqual(validationErrorBody);
    }
  });

  it('accepts exact price boundaries', async () => {
    const zero = await api()
      .post('/membership-plans')
      .send({
        name: 'Free Plan',
        durationMonths: 1,
        price: '0.00',
      })
      .expect(201);

    expect(zero.body.price).toBe('0.00');

    const max = await api()
      .post('/membership-plans')
      .send({
        name: 'Max Price Plan',
        durationMonths: 1,
        price: '9999999999.99',
      })
      .expect(201);

    expect(max.body.price).toBe('9999999999.99');
  });

  it('patches allowed fields and updates updatedAt', async () => {
    await admin.unsafe(`
      UPDATE app.membership_plans
      SET updated_at = '2020-01-01T00:00:00Z'
      WHERE id = '00000000-0000-4000-8000-000000000060'
    `);

    const before = await api()
      .get(`/membership-plans/${id(60)}`)
      .expect(200);

    const updated = await api()
      .patch(`/membership-plans/${id(60)}`)
      .send({
        name: 'Updated Monthly',
        description: 'Updated description',
        durationMonths: 2,
        price: '300.00',
        currency: 'EUR',
        isActive: false,
      })
      .expect(200)
      .expect('Cache-Control', 'private, no-store');

    expect(updated.body).toMatchObject({
      id: id(60),
      organizationId: atlas,
      name: 'Updated Monthly',
      description: 'Updated description',
      durationMonths: 2,
      price: '300.00',
      currency: 'EUR',
      isActive: false,
    });

    expect(updated.body.createdAt).toBe(before.body.createdAt);

    expect(
      Date.parse(updated.body.updatedAt),
    ).toBeGreaterThan(
      Date.parse('2020-01-01T00:00:00Z'),
    );
  });

  it('clears description with null and preserves omitted fields', async () => {
    const first = await api()
      .patch(`/membership-plans/${id(63)}`)
      .send({
        description: null,
      })
      .expect(200);

    expect(first.body.description).toBeNull();
    expect(first.body.name).toBe('Atlas Annual');

    const second = await api()
      .patch(`/membership-plans/${id(63)}`)
      .send({
        isActive: false,
      })
      .expect(200);

    expect(second.body.description).toBeNull();
    expect(second.body.name).toBe('Atlas Annual');
    expect(second.body.isActive).toBe(false);
  });

  it('rejects empty, unknown and immutable PATCH fields', async () => {
    const invalidBodies: Record<string, unknown>[] = [
      {},
      { id: id(999) },
      { organizationId: rif },
      { createdAt: '2026-01-01T00:00:00Z' },
      { updatedAt: '2026-01-01T00:00:00Z' },
      { unknown: 'value' },
      { price: 250 },
      { currency: 'mad' },
      { durationMonths: 0 },
    ];

    for (const body of invalidBodies) {
      const response = await api()
        .patch(`/membership-plans/${id(63)}`)
        .send(body)
        .expect(400);

      expect(response.body).toEqual(validationErrorBody);
    }
  });

  it('returns the same generic 404 for foreign and missing PATCH targets', async () => {
    const foreign = await api()
      .patch(`/membership-plans/${id(61)}`)
      .send({
        name: 'Should Not Update',
      })
      .expect(404);

    const missing = await api()
      .patch(`/membership-plans/${id(999)}`)
      .send({
        name: 'Missing',
      })
      .expect(404);

    expect(foreign.body).toEqual(missing.body);
    expect(missing.body).toEqual(notFoundBody);
  });

  it('preserves membership plan reference and dates when a referenced plan changes and deactivates', async () => {
    // Isolated synthetic fixtures: this scenario must not depend on the shared
    // fixture rows or on plan mutations made by earlier tests in this suite.
    const preservationCustomer = id(680);
    const preservationPlan = id(681);
    const preservationMembership = id(682);

    await admin`
      INSERT INTO app.customers (
        id, organization_id, site_id, first_name, last_name, phone, status
      ) VALUES (
        ${preservationCustomer}, ${atlas}, ${atlasOne},
        'Preservation', 'Subject', ${'+212600000099'}, 'active'
      )
    `;
    await admin`
      INSERT INTO app.membership_plans (
        id, organization_id, name, description, duration_months, price,
        currency, is_active, created_at
      ) VALUES (
        ${preservationPlan}, ${atlas}, ${'Preservation Monthly'}, ${null},
        ${1}, ${'300.00'}, ${'MAD'}, ${true}, ${'2026-06-01T00:00:00Z'}
      )
    `;
    await admin`
      INSERT INTO app.memberships (
        id, organization_id, site_id, customer_id, membership_plan_id,
        start_date, end_date, status
      ) VALUES (
        ${preservationMembership}, ${atlas}, ${atlasOne},
        ${preservationCustomer}, ${preservationPlan},
        ${'2026-03-01'}, ${'2026-08-31'}, 'active'
      )
    `;

    const readMembership = (membershipId: string) =>
      admin`
        SELECT
          membership_plan_id::text AS membership_plan_id,
          start_date::text AS start_date,
          end_date::text AS end_date
        FROM app.memberships
        WHERE id = ${membershipId}
      `;

    // Premise: the referenced plan is active before anything changes.
    const initial = await api()
      .get(`/membership-plans/${preservationPlan}`)
      .expect(200);

    expect(initial.body).toMatchObject({
      id: preservationPlan,
      organizationId: atlas,
      durationMonths: 1,
      isActive: true,
    });

    const before = await readMembership(preservationMembership);

    expect(before).toHaveLength(1);
    expect(before[0]).toMatchObject({
      membership_plan_id: preservationPlan,
      start_date: '2026-03-01',
      end_date: '2026-08-31',
    });

    // Change the plan duration; the membership dates are not recalculated.
    const rescheduled = await api()
      .patch(`/membership-plans/${preservationPlan}`)
      .send({ durationMonths: 6 })
      .expect(200);

    expect(rescheduled.body).toMatchObject({
      id: preservationPlan,
      durationMonths: 6,
      isActive: true,
    });

    const afterDurationChange = await readMembership(preservationMembership);

    expect(afterDurationChange).toHaveLength(1);
    expect(afterDurationChange[0]).toMatchObject({
      membership_plan_id: preservationPlan,
      start_date: '2026-03-01',
      end_date: '2026-08-31',
    });

    // Deactivate the referenced plan.
    const deactivated = await api()
      .patch(`/membership-plans/${preservationPlan}`)
      .send({ isActive: false })
      .expect(200);

    expect(deactivated.body).toMatchObject({
      id: preservationPlan,
      durationMonths: 6,
      isActive: false,
    });

    const afterDeactivation = await readMembership(preservationMembership);

    expect(afterDeactivation).toHaveLength(1);
    expect(afterDeactivation[0]).toMatchObject({
      membership_plan_id: preservationPlan,
      start_date: '2026-03-01',
      end_date: '2026-08-31',
    });

    // The now-inactive referenced plan is still readable in the same tenant.
    const detail = await api()
      .get(`/membership-plans/${preservationPlan}`)
      .expect(200)
      .expect('Cache-Control', 'private, no-store');

    expect(detail.body).toMatchObject({
      id: preservationPlan,
      organizationId: atlas,
      durationMonths: 6,
      isActive: false,
    });
  });

  it('rechecks revoked membership on the next request', async () => {
    const allowed = await api('manager')
      .get('/membership-plans')
      .expect(200);

    expect(allowed.body.items.length).toBeGreaterThan(0);

    await admin.unsafe(`
      UPDATE app.staff_memberships
      SET revoked_at = now()
      WHERE id = '00000000-0000-4000-8000-000000000033'
    `);

    const revoked = await api('manager')
      .get('/membership-plans')
      .expect(403);

    expect(revoked.body).toEqual(forbiddenBody);
  });

  it('does not leak internal database diagnostics', async () => {
    await admin.unsafe(`
      CREATE FUNCTION public.fail_plan_insert()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF NEW.name = 'Rollback Plan' THEN
          RAISE EXCEPTION 'private plan trigger detail';
        END IF;
        RETURN NEW;
      END
      $$
    `);

    await admin.unsafe(`
      CREATE TRIGGER fail_plan_insert
      AFTER INSERT ON app.membership_plans
      FOR EACH ROW
      EXECUTE FUNCTION public.fail_plan_insert()
    `);

    const response = await api()
      .post('/membership-plans')
      .send({
        name: 'Rollback Plan',
        durationMonths: 1,
        price: '100.00',
      })
      .expect(500)
      .expect('Cache-Control', 'private, no-store');

    expect(JSON.stringify(response.body))
      .not.toContain('private plan trigger detail');

    const rows = await admin.unsafe(`
      SELECT count(*)::int AS count
      FROM app.membership_plans
      WHERE name = 'Rollback Plan'
    `);

    expect(rows[0]?.count).toBe(0);
  });

  it('proves the restricted role cannot write generated columns', async () => {
    const failure = await database
      .withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`
          INSERT INTO app.membership_plans (
            id,
            organization_id,
            name,
            duration_months,
            price
          )
          VALUES (
            ${id(998)},
            ${atlas},
            ${'Forbidden Generated Id'},
            ${1},
            ${'100.00'}
          )
        `),
      )
      .catch((error: unknown) => error);

    expectDatabaseCode(failure, '42501');

    const rows = await admin.unsafe(`
      SELECT count(*)::int AS count
      FROM app.membership_plans
      WHERE id = '00000000-0000-4000-8000-000000000998'
    `);

    expect(rows[0]?.count).toBe(0);
  });
});
