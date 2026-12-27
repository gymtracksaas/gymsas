import { deterministicId } from './perf-stats.js';
import { rebuildDashboardCashProjection } from './perf-seed.js';
import type { CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

export const CASABLANCA = 'Africa/Casablanca';
export const TOKYO = 'Asia/Tokyo';

export const incidentOrganizationId = deterministicId('ledger-incident:organization');
export const incidentOtherOrganizationId = deterministicId('ledger-incident:other-organization');
export const incidentSiteCasablancaId = deterministicId('ledger-incident:site:casablanca');
export const incidentSiteTokyoId = deterministicId('ledger-incident:site:tokyo');
export const incidentOtherSiteId = deterministicId('ledger-incident:other-site');
export const incidentOwnerId = deterministicId('ledger-incident:owner');
export const incidentStaffId = deterministicId('ledger-incident:staff');
export const incidentRevokedId = deterministicId('ledger-incident:revoked');
export const incidentOtherOwnerId = deterministicId('ledger-incident:other-owner');
export const incidentStaffRoleId = deterministicId('ledger-incident:staff-role');
export const incidentPlanId = deterministicId('ledger-incident:plan');
export const incidentOtherPlanId = deterministicId('ledger-incident:other-plan');
export const incidentCasablancaCustomerId = deterministicId('ledger-incident:customer:casablanca');
export const incidentTokyoCustomerId = deterministicId('ledger-incident:customer:tokyo');
export const incidentOtherCustomerId = deterministicId('ledger-incident:other-customer');
export const incidentCasablancaMembershipId = deterministicId('ledger-incident:membership:casablanca');
export const incidentTokyoMembershipId = deterministicId('ledger-incident:membership:tokyo');
export const incidentOtherMembershipId = deterministicId('ledger-incident:membership:other');
export const incidentCasablancaPeriodId = deterministicId('ledger-incident:period:casablanca');
export const incidentTokyoPeriodId = deterministicId('ledger-incident:period:tokyo');
export const incidentOtherPeriodId = deterministicId('ledger-incident:period:other');
export const incidentOwnerMembershipId = deterministicId('ledger-incident:staff-membership:owner');
export const incidentStaffMembershipId = deterministicId('ledger-incident:staff-membership:staff');
export const incidentRevokedMembershipId = deterministicId('ledger-incident:staff-membership:revoked');
export const incidentOtherOwnerMembershipId = deterministicId('ledger-incident:staff-membership:other-owner');
export const incidentStaffAssignmentId = deterministicId('ledger-incident:assignment:staff');

export type FixtureSite = { id: string; organizationId: string; name: string; timezone: string };
export type FixturePeriod = { id: string; organizationId: string; siteId: string; membershipId: string };
export type FixturePayment = {
  id: string;
  organizationId: string;
  periodId: string;
  periodSiteId: string;
  collectedSiteId: string;
  membershipId: string;
  amountMinor: string;
  receivedAt: string | null;
  receivedAtExpected?: string;
  receivedLocal?: string;
  collectionLocalDate?: string;
  recordedAt: string;
  recordedByAuthUserId: string;
  reversal?: { reason: string; reversedAt: string };
};

export const incidentSites: readonly FixtureSite[] = [
  { id: incidentSiteCasablancaId, organizationId: incidentOrganizationId, name: 'Caisse Casa', timezone: CASABLANCA },
  { id: incidentSiteTokyoId, organizationId: incidentOrganizationId, name: 'Caisse Tokyo', timezone: TOKYO },
  { id: incidentOtherSiteId, organizationId: incidentOtherOrganizationId, name: 'Caisse Autre', timezone: CASABLANCA },
];

const incidentPayment = (
  key: number,
  input: Omit<FixturePayment, 'id' | 'organizationId' | 'membershipId' | 'periodSiteId'> & { periodId: string; reversal?: { reason: string; reversedAt: string } },
): FixturePayment => ({
  id: deterministicId(`ledger-incident:payment:${key}`),
  organizationId: incidentOrganizationId,
  membershipId: input.periodId === incidentTokyoPeriodId ? incidentTokyoMembershipId : incidentCasablancaMembershipId,
  periodSiteId: input.periodId === incidentTokyoPeriodId ? incidentSiteTokyoId : incidentSiteCasablancaId,
  ...input,
});

export const incidentPayments: readonly FixturePayment[] = [
  incidentPayment(1, {
    periodId: incidentCasablancaPeriodId, collectedSiteId: incidentSiteCasablancaId, amountMinor: '10101',
    receivedAt: '2026-11-05T10:00:00.000Z', recordedAt: '2026-11-05T10:01:00.000Z', recordedByAuthUserId: incidentOwnerId,
  }),
  incidentPayment(2, {
    periodId: incidentCasablancaPeriodId, collectedSiteId: incidentSiteCasablancaId, amountMinor: '10202',
    receivedAt: '2026-11-15T10:00:00.000Z', recordedAt: '2026-11-15T10:01:00.000Z', recordedByAuthUserId: incidentStaffId,
    reversal: { reason: 'Synthetic incident correction', reversedAt: '2026-11-20T09:00:00.000Z' },
  }),
  incidentPayment(3, {
    periodId: incidentCasablancaPeriodId, collectedSiteId: incidentSiteCasablancaId, amountMinor: '10303',
    receivedAt: '2026-11-30T22:59:59.000Z', recordedAt: '2026-11-30T23:00:00.000Z', recordedByAuthUserId: incidentOwnerId,
  }),
  incidentPayment(4, {
    periodId: incidentCasablancaPeriodId, collectedSiteId: incidentSiteCasablancaId, amountMinor: '10404',
    receivedAt: null,
    receivedLocal: '2026-12-01T00:00:00', collectionLocalDate: '2026-12-01',
    recordedAt: '2026-12-01T00:00:01.000Z', recordedByAuthUserId: incidentOwnerId,
  }),
  incidentPayment(5, {
    periodId: incidentCasablancaPeriodId, collectedSiteId: incidentSiteTokyoId, amountMinor: '10505',
    receivedAt: '2026-11-30T16:30:00.000Z', recordedAt: '2026-12-01T08:00:00.000Z', recordedByAuthUserId: incidentStaffId,
  }),
  incidentPayment(6, {
    periodId: incidentCasablancaPeriodId, collectedSiteId: incidentSiteCasablancaId, amountMinor: '10606',
    receivedAt: '2026-12-05T09:00:00.000Z', recordedAt: '2026-12-10T12:00:00.000Z', recordedByAuthUserId: incidentOwnerId,
  }),
  incidentPayment(7, {
    periodId: incidentCasablancaPeriodId, collectedSiteId: incidentSiteCasablancaId, amountMinor: '10707',
    receivedAt: '2026-12-05T09:00:00.000Z', recordedAt: '2026-12-10T12:00:00.000Z', recordedByAuthUserId: incidentStaffId,
  }),
  incidentPayment(8, {
    periodId: incidentTokyoPeriodId, collectedSiteId: incidentSiteTokyoId, amountMinor: '10808',
    receivedAt: '2026-12-10T12:00:00.000Z', recordedAt: '2026-12-10T11:00:00.000Z', recordedByAuthUserId: incidentOwnerId,
  }),
  incidentPayment(9, {
    periodId: incidentTokyoPeriodId, collectedSiteId: incidentSiteCasablancaId, amountMinor: '10909',
    receivedAt: '2026-12-15T12:00:00.000Z', recordedAt: '2026-12-16T00:00:00.000Z', recordedByAuthUserId: incidentOwnerId,
  }),
  incidentPayment(10, {
    periodId: incidentCasablancaPeriodId, collectedSiteId: incidentSiteCasablancaId, amountMinor: '11010',
    receivedAt: '2026-12-20T20:00:00.000Z', recordedAt: '2026-12-20T20:00:00.000Z', recordedByAuthUserId: incidentOwnerId,
  }),
  incidentPayment(11, {
    periodId: incidentCasablancaPeriodId, collectedSiteId: incidentSiteCasablancaId, amountMinor: '11111',
    receivedAt: '2026-12-31T22:59:59.000Z', recordedAt: '2026-12-31T23:00:00.000Z', recordedByAuthUserId: incidentStaffId,
  }),
];

const ramadanPayment = (key: number, amountMinor: string, receivedAt: string, recordedAt: string): FixturePayment => ({
  id: deterministicId(`ledger-ramadan:payment:${key}`),
  organizationId: incidentOtherOrganizationId,
  periodId: incidentOtherPeriodId,
  periodSiteId: incidentOtherSiteId,
  collectedSiteId: incidentOtherSiteId,
  membershipId: incidentOtherMembershipId,
  amountMinor,
  receivedAt,
  recordedAt,
  recordedByAuthUserId: incidentOtherOwnerId,
});

export const ramadanPayments: readonly FixturePayment[] = [
  ramadanPayment(1, '20101', '2026-02-14T23:00:00.000Z', '2026-02-14T23:00:01.000Z'),
  ramadanPayment(2, '20202', '2026-02-15T01:59:59.000Z', '2026-02-15T02:00:00.000Z'),
  ramadanPayment(3, '20303', '2026-02-15T02:00:00.000Z', '2026-02-15T02:00:01.000Z'),
  ramadanPayment(4, '20404', '2026-02-15T23:59:59.000Z', '2026-02-16T00:00:00.000Z'),
  ramadanPayment(5, '20505', '2026-02-14T22:59:59.000Z', '2026-02-14T23:00:00.000Z'),
  ramadanPayment(6, '20606', '2026-02-16T00:00:00.000Z', '2026-02-16T00:00:01.000Z'),
  ramadanPayment(7, '30101', '2026-03-22T00:00:00.000Z', '2026-03-22T00:00:01.000Z'),
  ramadanPayment(8, '30202', '2026-03-22T01:59:59.000Z', '2026-03-22T02:00:00.000Z'),
  ramadanPayment(9, '30303', '2026-03-22T02:00:00.000Z', '2026-03-22T02:00:01.000Z'),
  ramadanPayment(10, '30404', '2026-03-22T22:59:59.000Z', '2026-03-22T23:00:00.000Z'),
  ramadanPayment(11, '30505', '2026-03-22T23:00:00.000Z', '2026-03-22T23:00:01.000Z'),
  ramadanPayment(12, '30606', '2026-03-21T23:59:59.000Z', '2026-03-22T00:00:00.000Z'),
];

export const allFixturePayments: readonly FixturePayment[] = [...incidentPayments, ...ramadanPayments];

const siteTimeZone = new Map(incidentSites.map((site) => [site.id, site.timezone]));
const periodSite = new Map<string, string>([
  [incidentCasablancaPeriodId, incidentSiteCasablancaId],
  [incidentTokyoPeriodId, incidentSiteTokyoId],
  [incidentOtherPeriodId, incidentOtherSiteId],
]);

export function siteLocalDate(instant: string | Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(instant));
  const value = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export type LedgerFilter = {
  siteId?: string;
  recordedByAuthUserId?: string;
  receivedFrom?: string;
  receivedTo?: string;
};

export type ExpectedLedgerItem = {
  id: string;
  membershipId: string;
  siteId: string;
  amountMinor: string;
  receivedAt: string | null;
  recordedAt: string;
  recordedByAuthUserId: string;
  reversal: { reason: string; reversedAt: string } | null;
};

export type ExpectedLedgerPage = {
  items: ExpectedLedgerItem[];
  hasMore: boolean;
  limit: number;
  offset: number;
  matchingIds: string[];
};

export function expectedLedgerPage(
  payments: readonly FixturePayment[],
  filter: LedgerFilter,
  limit: number,
  offset: number,
  visiblePeriodSiteIds: readonly string[] | null = null,
): ExpectedLedgerPage {
  const matching = payments
    .filter((payment) => {
      const collectionSite = siteTimeZone.get(payment.collectedSiteId);
      const resolvedPeriodSite = periodSite.get(payment.periodId) ?? payment.periodSiteId;
      if (!collectionSite) throw new Error(`Unknown collection site ${payment.collectedSiteId}`);
      if (filter.siteId !== undefined && resolvedPeriodSite !== filter.siteId) return false;
      if (visiblePeriodSiteIds !== null && (!visiblePeriodSiteIds.includes(resolvedPeriodSite) || !visiblePeriodSiteIds.includes(payment.collectedSiteId))) return false;
      if (filter.recordedByAuthUserId !== undefined && payment.recordedByAuthUserId !== filter.recordedByAuthUserId) return false;
      const day = payment.collectionLocalDate ?? siteLocalDate(payment.receivedAt!, collectionSite);
      if (filter.receivedFrom !== undefined && day < filter.receivedFrom) return false;
      if (filter.receivedTo !== undefined && day > filter.receivedTo) return false;
      return true;
    })
    .sort((left, right) => {
      const byRecordedAt = Date.parse(right.recordedAt) - Date.parse(left.recordedAt);
      if (byRecordedAt !== 0) return byRecordedAt;
      return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
    });
  const page = matching.slice(offset, offset + limit);
  return {
    items: page.map((payment) => ({
      id: payment.id,
      membershipId: payment.membershipId,
      siteId: periodSite.get(payment.periodId) ?? payment.periodSiteId,
      amountMinor: payment.amountMinor,
      receivedAt: payment.receivedAtExpected ?? payment.receivedAt,
      recordedAt: payment.recordedAt,
      recordedByAuthUserId: payment.recordedByAuthUserId,
      reversal: payment.reversal ? { ...payment.reversal } : null,
    })),
    hasMore: matching.length > offset + limit,
    limit,
    offset,
    matchingIds: matching.map((payment) => payment.id),
  };
}

type ResponseItem = {
  id?: unknown;
  membershipId?: unknown;
  siteId?: unknown;
  amountMinor?: unknown;
  receivedAt?: unknown;
  recordedAt?: unknown;
  recordedBy?: { id?: unknown } | null;
  reversal?: { reason?: unknown; reversedAt?: unknown } | null;
};

type ResponsePage = { items?: unknown; hasMore?: unknown; limit?: unknown; offset?: unknown };

function normalizeInstant(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function displayValue(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? 'undefined';
}

export function compareLedgerPage(response: unknown, expected: ExpectedLedgerPage): string[] {
  const page = response as ResponsePage | null | undefined;
  if (!page || typeof page !== 'object' || !Array.isArray(page.items)) return ['response is not a ledger page'];
  const mismatches: string[] = [];
  if (page.hasMore !== expected.hasMore) mismatches.push(`hasMore expected ${expected.hasMore} got ${displayValue(page.hasMore)}`);
  if (page.limit !== expected.limit) mismatches.push(`limit expected ${expected.limit} got ${displayValue(page.limit)}`);
  if (page.offset !== expected.offset) mismatches.push(`offset expected ${expected.offset} got ${displayValue(page.offset)}`);
  if (page.items.length !== expected.items.length) {
    mismatches.push(`item count expected ${expected.items.length} got ${page.items.length}`);
  }
  const ids = page.items.map((item) => {
    const value = (item as ResponseItem | null)?.id;
    return typeof value === 'string' ? value : '<missing>';
  });
  if (new Set(ids).size !== ids.length) mismatches.push('duplicate item ids');
  const expectedIds = expected.items.map((item) => item.id);
  if (ids.join() !== expectedIds.join()) {
    mismatches.push(`order expected ${expectedIds.join(',')} got ${ids.join(',')}`);
  }
  const count = Math.min(page.items.length, expected.items.length);
  for (let index = 0; index < count; index += 1) {
    const actual = page.items[index] as ResponseItem | null;
    const want = expected.items[index]!;
    if (!actual || typeof actual !== 'object') {
      mismatches.push(`item ${index}: missing`);
      continue;
    }
    if (actual.id !== want.id) mismatches.push(`item ${index}: id expected ${want.id} got ${displayValue(actual.id)}`);
    if (actual.membershipId !== want.membershipId) mismatches.push(`item ${index}: membershipId differs`);
    if (actual.siteId !== want.siteId) mismatches.push(`item ${index}: siteId expected ${want.siteId} got ${displayValue(actual.siteId)}`);
    if (actual.amountMinor !== want.amountMinor) mismatches.push(`item ${index}: amountMinor expected ${want.amountMinor} got ${displayValue(actual.amountMinor)}`);
    if (want.receivedAt === null) {
      if (normalizeInstant(actual.receivedAt) === null) mismatches.push(`item ${index}: receivedAt is not a timestamp`);
    } else if (normalizeInstant(actual.receivedAt) !== normalizeInstant(want.receivedAt)) {
      mismatches.push(`item ${index}: receivedAt differs`);
    }
    if (normalizeInstant(actual.recordedAt) !== normalizeInstant(want.recordedAt)) mismatches.push(`item ${index}: recordedAt differs`);
    if (actual.recordedBy?.id !== want.recordedByAuthUserId) mismatches.push(`item ${index}: recordedBy id differs`);
    if (want.reversal === null) {
      if (actual.reversal !== null && actual.reversal !== undefined) mismatches.push(`item ${index}: unexpected reversal`);
    } else if (
      !actual.reversal ||
      actual.reversal.reason !== want.reversal.reason ||
      normalizeInstant(actual.reversal.reversedAt) !== normalizeInstant(want.reversal.reversedAt)
    ) {
      mismatches.push(`item ${index}: reversal differs`);
    }
  }
  return mismatches;
}

export const incidentFilterCases = {
  all: {},
  lower_nov1: { receivedFrom: '2026-11-01' },
  lower_dec1: { receivedFrom: '2026-12-01' },
  upper_nov30: { receivedTo: '2026-11-30' },
  both_nov: { receivedFrom: '2026-11-01', receivedTo: '2026-11-30' },
  same_day_dec5: { receivedFrom: '2026-12-05', receivedTo: '2026-12-05' },
  future_2027: { receivedFrom: '2027-01-01' },
  collector_dec: { recordedByAuthUserId: incidentStaffId, receivedFrom: '2026-12-01' },
  site_casablanca_dec: { siteId: incidentSiteCasablancaId, receivedFrom: '2026-12-01' },
} as const satisfies Record<string, LedgerFilter>;

export const ramadanFilterCases = {
  feb_transition_day: { receivedFrom: '2026-02-15', receivedTo: '2026-02-15' },
  mar_transition_day: { receivedFrom: '2026-03-22', receivedTo: '2026-03-22' },
} as const satisfies Record<string, LedgerFilter>;

export async function resolveIncidentPayments(admin: CustomerPostgresHarness['admin']): Promise<FixturePayment[]> {
  return Promise.all(incidentPayments.map(async (payment) => {
    if (!payment.receivedLocal) return payment;
    const site = incidentSites.find(({ id }) => id === payment.collectedSiteId);
    if (!site) throw new Error('Unknown incident collection site');
    const [row] = await admin<{ received_at: Date | string }[]>`
      SELECT (${payment.receivedLocal}::text::timestamp AT TIME ZONE ${site.timezone}) AS received_at`;
    if (!row) throw new Error('Missing resolved incident fixture timestamp');
    const receivedAt = row.received_at instanceof Date ? row.received_at : new Date(row.received_at);
    return { ...payment, receivedAtExpected: receivedAt.toISOString() };
  }));
}

export async function seedLedgerFixtures(admin: CustomerPostgresHarness['admin']): Promise<void> {
  await admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`INSERT INTO auth.users VALUES
      (${incidentOwnerId}), (${incidentStaffId}), (${incidentRevokedId}), (${incidentOtherOwnerId})`;
    await sql`INSERT INTO app.organizations(id, name, slug, status) VALUES
      (${incidentOrganizationId}, 'Caisse Incident', 'caisse-incident', 'active'),
      (${incidentOtherOrganizationId}, 'Caisse Autre', 'caisse-autre', 'active')`;
    await sql`INSERT INTO app.sites(id, organization_id, name, timezone) VALUES
      (${incidentSiteCasablancaId}, ${incidentOrganizationId}, 'Caisse Casa', ${CASABLANCA}),
      (${incidentSiteTokyoId}, ${incidentOrganizationId}, 'Caisse Tokyo', ${TOKYO}),
      (${incidentOtherSiteId}, ${incidentOtherOrganizationId}, 'Caisse Autre', ${CASABLANCA})`;
    await sql`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
      (${incidentStaffRoleId}, ${incidentOrganizationId}, 'Caisse Ledger Reader', 1)`;
    await sql`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
      (${incidentStaffRoleId}, 'payments.read'), (${incidentStaffRoleId}, 'periods.read')`;
    await sql`INSERT INTO app.staff_memberships
      (id, organization_id, auth_user_id, role, custom_role_id, display_name, contact_email, revoked_at) VALUES
      (${incidentOwnerMembershipId}, ${incidentOrganizationId}, ${incidentOwnerId}, 'owner', NULL, 'Caisse Owner', 'caisse.owner@incident.test', NULL),
      (${incidentStaffMembershipId}, ${incidentOrganizationId}, ${incidentStaffId}, NULL, ${incidentStaffRoleId}, 'Caisse Staff', 'caisse.staff@incident.test', NULL),
      (${incidentRevokedMembershipId}, ${incidentOrganizationId}, ${incidentRevokedId}, 'manager', NULL, 'Caisse Revoked', 'caisse.revoked@incident.test', '2026-01-01T00:00:00Z'::timestamptz),
      (${incidentOtherOwnerMembershipId}, ${incidentOtherOrganizationId}, ${incidentOtherOwnerId}, 'owner', NULL, 'Autre Owner', 'caisse.other@incident.test', NULL)`;
    await sql`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
      (${incidentStaffAssignmentId}, ${incidentOrganizationId}, ${incidentStaffMembershipId}, ${incidentSiteCasablancaId})`;
    await sql`SET LOCAL session_replication_role = origin`;
    await sql`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status) VALUES
      (${incidentCasablancaCustomerId}, ${incidentOrganizationId}, ${incidentSiteCasablancaId}, 'Caisse', 'Casa', '+212610000501', 'active'),
      (${incidentTokyoCustomerId}, ${incidentOrganizationId}, ${incidentSiteTokyoId}, 'Caisse', 'Tokyo', '+212610000502', 'active'),
      (${incidentOtherCustomerId}, ${incidentOtherOrganizationId}, ${incidentOtherSiteId}, 'Caisse', 'Autre', '+212610000503', 'active')`;
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price) VALUES
      (${incidentPlanId}, ${incidentOrganizationId}, 'Caisse Monthly', 1, 250),
      (${incidentOtherPlanId}, ${incidentOtherOrganizationId}, 'Caisse Other Monthly', 1, 250)`;
    await sql`INSERT INTO app.memberships
      (id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status,
        price_minor, interval_months, calendar_rule_id, currency) VALUES
      (${incidentCasablancaMembershipId}, ${incidentOrganizationId}, ${incidentSiteCasablancaId}, ${incidentCasablancaCustomerId}, ${incidentPlanId}, '2026-10-01', '2027-01-01', 'active', 25000, 1, 'calendar_anniversary_v1', 'MAD'),
      (${incidentTokyoMembershipId}, ${incidentOrganizationId}, ${incidentSiteTokyoId}, ${incidentTokyoCustomerId}, ${incidentPlanId}, '2026-10-01', '2027-01-01', 'active', 25000, 1, 'calendar_anniversary_v1', 'MAD'),
      (${incidentOtherMembershipId}, ${incidentOtherOrganizationId}, ${incidentOtherSiteId}, ${incidentOtherCustomerId}, ${incidentOtherPlanId}, '2026-02-01', '2026-05-01', 'active', 25000, 1, 'calendar_anniversary_v1', 'MAD')`;
    await sql`INSERT INTO app.membership_periods
      (id, organization_id, site_id, customer_id, membership_id, starts_on, ends_on_exclusive, due_date, price_minor, status) VALUES
      (${incidentCasablancaPeriodId}, ${incidentOrganizationId}, ${incidentSiteCasablancaId}, ${incidentCasablancaCustomerId}, ${incidentCasablancaMembershipId}, '2026-11-01', '2026-12-01', '2026-11-01', 25000, 'expected'),
      (${incidentTokyoPeriodId}, ${incidentOrganizationId}, ${incidentSiteTokyoId}, ${incidentTokyoCustomerId}, ${incidentTokyoMembershipId}, '2026-11-01', '2026-12-01', '2026-11-01', 25000, 'expected'),
      (${incidentOtherPeriodId}, ${incidentOtherOrganizationId}, ${incidentOtherSiteId}, ${incidentOtherCustomerId}, ${incidentOtherMembershipId}, '2026-02-01', '2026-03-01', '2026-02-01', 25000, 'expected')`;
    for (const payment of allFixturePayments) {
      if (payment.receivedAt === null && payment.receivedLocal !== undefined) {
        const timezone = siteTimeZone.get(payment.collectedSiteId);
        if (!timezone) throw new Error(`Unknown collection site ${payment.collectedSiteId}`);
        await sql`INSERT INTO app.payments
          (id, organization_id, membership_period_id, amount_minor, received_at, recorded_at, recorded_by_auth_user_id, collected_site_id)
          VALUES (${payment.id}, ${payment.organizationId}, ${payment.periodId}, ${payment.amountMinor},
            (${payment.receivedLocal}::text::timestamp AT TIME ZONE ${timezone}),
            ${payment.recordedAt}, ${payment.recordedByAuthUserId}, ${payment.collectedSiteId})`;
      } else {
        await sql`INSERT INTO app.payments
          (id, organization_id, membership_period_id, amount_minor, received_at, recorded_at, recorded_by_auth_user_id, collected_site_id)
          VALUES (${payment.id}, ${payment.organizationId}, ${payment.periodId}, ${payment.amountMinor}, ${payment.receivedAt},
            ${payment.recordedAt}, ${payment.recordedByAuthUserId}, ${payment.collectedSiteId})`;
      }
      if (payment.reversal) {
        await sql`INSERT INTO app.payment_reversals
          (organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
          VALUES (${payment.organizationId}, ${payment.id}, ${payment.recordedByAuthUserId}, ${payment.reversal.reason}, ${payment.reversal.reversedAt})`;
      }
    }
  });
  await rebuildDashboardCashProjection(admin);
}
