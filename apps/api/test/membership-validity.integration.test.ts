import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import { MembershipPaymentService } from '../src/memberships/membership-payment.service.js';
import { CoverageBatchService } from '../src/memberships/coverage-batch.service.js';
import { customerFixture, id, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { customerApiClient, verifySyntheticCustomerJwt } from './support/customer-http-test.js';

const { atlas, atlasOne, atlasTwo, suspendedOrg } = customerFixture;
let harness: CustomerPostgresHarness;
let app: INestApplication;
const api = (token = 'owner', organization = atlas) => customerApiClient(app, atlas)(token, organization);

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  const module = await Test.createTestingModule({
    controllers: [MembershipsController],
    providers: [SupabaseJwtGuard,
      realCredentialGateProvider(harness.database),
      { provide: SupabaseJwtService, useValue: { verify: verifySyntheticCustomerJwt } },
      { provide: DatabaseService, useValue: harness.database },
      // The Membership services take the rollout state as a dependency. This
      // module is built by hand, so it has to provide it: the deployed
      // default, with nothing activated, is what this suite asserts against.
      { provide: RbacRolloutState, useValue: RbacRolloutState.disabled() },
      MembershipsReadService, MembershipsWriteService, MembershipPaymentService, CoverageBatchService],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 120000);

beforeEach(async () => {
  await harness.admin`UPDATE app.organizations SET status = 'active' WHERE id = ${atlas}`;
  await harness.admin`UPDATE app.sites SET timezone = 'UTC' WHERE organization_id = ${atlas}`;
  await harness.admin`UPDATE app.memberships SET status = 'active', start_date = '2026-10-01', end_date = '2026-11-01' WHERE organization_id = ${atlas}`;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime('2026-11-01T12:00:00.000Z');
});

afterEach(() => vi.useRealTimers());
afterAll(async () => {
  if (app) { await app.close(); }
  if (harness) { await harness.close(); }
});

describe('membership validity under restricted PostgreSQL', () => {
  it.each([
    ['2026-09-30T23:59:59.999Z', 'scheduled'],
    ['2026-10-01T00:00:00.000Z', 'active'],
    ['2026-11-01T23:59:59.999Z', 'active'],
    ['2026-11-02T00:00:00.000Z', 'expired'],
  ])('uses inclusive site dates at %s', async (instant, expected) => {
    vi.setSystemTime(instant);
    const detail = await api().get(`/memberships/${id(70)}`).expect(200);
    expect(detail.body.status).toBe('active');
    expect(detail.body.validity).toEqual({ status: expected, timezone: 'UTC', localDate: instant.slice(0, 10), evaluatedAt: instant });
    const list = await api().get(`/memberships?effectiveStatus=${expected}&memberId=${id(50)}&include=relations`).expect(200);
    expect(list.body.items).toHaveLength(1);
    expect(list.body.items[0].validity).toEqual(detail.body.validity);
  });

  it('filters per-site dates before limit/offset and preserves hasMore', async () => {
    await harness.admin`UPDATE app.sites SET timezone = 'Pacific/Kiritimati' WHERE id = ${atlasOne}`;
    await harness.admin`UPDATE app.sites SET timezone = 'Pacific/Honolulu' WHERE id = ${atlasTwo}`;
    vi.setSystemTime('2026-11-01T10:30:00.000Z');
    const expired = await api().get('/memberships?effectiveStatus=expired&limit=1').expect(200);
    expect(expired.body.items).toHaveLength(1);
    expect(expired.body.items[0].id).toBe(id(70));
    expect(expired.body.items[0].validity.localDate).toBe('2026-11-02');
    expect(expired.body.hasMore).toBe(false);
    const active = await api().get('/memberships?effectiveStatus=active&limit=1').expect(200);
    expect(active.body.items[0].id).toBe(id(71));
    expect(active.body.items[0].validity.localDate).toBe('2026-11-01');
    const exhausted = await api().get('/memberships?effectiveStatus=active&limit=1&offset=1').expect(200);
    expect(exhausted.body.items).toEqual([]);
    expect(exhausted.body.hasMore).toBe(false);
    const stored = await api().get('/memberships?status=active').expect(200);
    expect(stored.body.items).toHaveLength(2);
  });

  it.each(['suspended', 'cancelled', 'expired'])('never reactivates a manually %s record', async (status) => {
    await harness.admin`UPDATE app.memberships SET status = ${status} WHERE id = ${id(70)}`;
    for (const instant of ['2026-09-01T12:00:00.000Z', '2026-10-16T12:00:00.000Z', '2026-12-01T12:00:00.000Z']) {
      vi.setSystemTime(instant);
      const response = await api().get(`/memberships/${id(70)}`).expect(200);
      expect(response.body.validity.status).toBe(status);
      expect(response.body.status).toBe(status);
    }
  });

  it('handles a leap-day one-day membership without mutating its history', async () => {
    await harness.admin`UPDATE app.memberships SET start_date = '2024-02-29', end_date = '2024-02-29' WHERE id = ${id(70)}`;
    const capture = () => harness.admin`SELECT status, start_date::text, end_date::text, updated_at FROM app.memberships WHERE id = ${id(70)}`;
    const before = await capture();
    expect(before).toHaveLength(1);
    for (const [instant, status] of [['2024-02-28T23:59:59.999Z', 'scheduled'], ['2024-02-29T23:59:59.999Z', 'active'], ['2024-03-01T00:00:00.000Z', 'expired']]) {
      vi.setSystemTime(instant);
      const result = await api().get(`/memberships/${id(70)}`).expect(200);
      expect(result.body.validity.status).toBe(status);
    }
    expect(await capture()).toEqual(before);
  });

  it('uses Casablanca clock changes and each freshly read site timezone', async () => {
    await harness.admin`UPDATE app.sites SET timezone = 'Africa/Casablanca' WHERE id = ${atlasOne}`;
    await harness.admin`UPDATE app.memberships SET start_date = '2026-03-22', end_date = '2026-03-22' WHERE id = ${id(70)}`;
    vi.setSystemTime('2026-03-22T23:30:00.000Z');
    const local = await api().get(`/memberships/${id(70)}`).expect(200);
    expect(local.body.validity).toMatchObject({ timezone: 'Africa/Casablanca', localDate: '2026-03-23', status: 'expired' });
    await harness.admin`UPDATE app.sites SET timezone = 'UTC' WHERE id = ${atlasOne}`;
    const utc = await api().get(`/memberships/${id(70)}`).expect(200);
    expect(utc.body.validity).toMatchObject({ timezone: 'UTC', localDate: '2026-03-22', status: 'active' });
  });

  it('keeps a Casablanca membership active until midnight on its last day', async () => {
    await harness.admin`UPDATE app.sites SET timezone = 'Africa/Casablanca' WHERE id = ${atlasOne}`;
    await harness.admin`UPDATE app.memberships SET start_date = '2026-12-01', end_date = '2026-12-31' WHERE id = ${id(70)}`;
    for (const [instant, localDate, status] of [
      ['2026-12-31T23:30:00.000Z', '2026-12-31', 'active'],
      ['2027-01-01T00:00:00.000Z', '2027-01-01', 'expired'],
    ] as const) {
      vi.setSystemTime(instant);
      const detail = await api().get(`/memberships/${id(70)}`).expect(200);
      expect(detail.body.validity).toMatchObject({ localDate, status });
      const list = await api().get(`/memberships?effectiveStatus=${status}&memberId=${id(50)}`).expect(200);
      expect(list.body.items).toHaveLength(1);
    }
  });

  it('recomputes after explicit date edits while preserving stored manual status', async () => {
    vi.setSystemTime('2026-12-01T12:00:00.000Z');
    const before = await api().get(`/memberships/${id(70)}`).expect(200);
    expect(before.body.validity.status).toBe('expired');
    await api().patch(`/memberships/${id(70)}`).send({ endDate: '2026-12-31' }).expect(200);
    const after = await api().get(`/memberships/${id(70)}`).expect(200);
    expect(after.body.status).toBe('active');
    expect(after.body.validity.status).toBe('active');
    await api().patch(`/memberships/${id(70)}`).send({ status: 'cancelled' }).expect(200);
    const cancelled = await api().get(`/memberships/${id(70)}`).expect(200);
    expect(cancelled.body.validity.status).toBe('cancelled');
  });

  it('retains staff, tenant, site and suspended read boundaries', async () => {
    const manager = await api('manager').get('/memberships?effectiveStatus=active').expect(200);
    expect(manager.body.items.map((row: { id: string }) => row.id)).toEqual([id(70)]);
    await api('manager').get(`/memberships/${id(71)}`).expect(404);
    await api().get(`/memberships/${id(72)}`).expect(404);
    await api('revokedManager').get('/memberships?effectiveStatus=active').expect(403);
    const suspended = await api('suspendedOwner', suspendedOrg).get(`/memberships/${id(73)}`).expect(200);
    expect(suspended.body.validity).toBeDefined();
    await api('suspendedOwner', suspendedOrg).patch(`/memberships/${id(73)}`).send({ endDate: '2026-12-31' }).expect(409);
    const empty = await api('zeroSiteManager').get('/memberships?effectiveStatus=active').expect(200);
    expect(empty.body.items).toEqual([]);
    await harness.admin`UPDATE app.organizations SET status = 'suspended' WHERE id = ${atlas}`;
    const historical = await api('manager').get(`/memberships/${id(70)}`).expect(200);
    expect(historical.body.validity.status).toBe('active');
    await api('manager').patch(`/memberships/${id(70)}`).send({ status: 'suspended' }).expect(409);
  });

  it.each(['effectiveStatus=paid', 'effectiveStatus=', 'effectiveStatus=active&effectiveStatus=expired'])(
    'rejects an invalid effective-status filter: %s', async (query) => { await api().get(`/memberships?${query}`).expect(400); },
  );
});
