import type { CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { uuidsIn } from './dashboard-outcome.js';

type Admin = CustomerPostgresHarness['admin'];

export type Bucket = { count: number; net: bigint; reversedCount: number; reversedAmount: bigint };
export type Buckets = { today: Bucket; week: Bucket; month: Bucket };

export type SummaryOracle = {
  siteIds: string[];
  siteNames: Map<string, string>;
  sites: Map<string, Buckets>;
  collectors: Map<string, Buckets>;
  organization: Buckets;
  groups: number;
};

const periods = ['today', 'week', 'month'] as const;

function emptyBucket(): Bucket {
  return { count: 0, net: 0n, reversedCount: 0, reversedAmount: 0n };
}

function emptyBuckets(): Buckets {
  return { today: emptyBucket(), week: emptyBucket(), month: emptyBucket() };
}

export async function loadSummaryOracle(
  admin: Admin,
  organizationId: string,
  visibleSiteIds: readonly string[] | null,
  reference?: Date,
): Promise<SummaryOracle> {
  const referenceIso = reference?.toISOString() ?? null;
  const siteFilter = visibleSiteIds === null ? null : [...visibleSiteIds];
  const sites = await admin<{ id: string; name: string; today: string; week: string; month: string }[]>`
    SELECT s.id, s.name,
      to_char(date_trunc('day', COALESCE(${referenceIso}::timestamptz, now()) AT TIME ZONE s.timezone), 'YYYY-MM-DD') AS today,
      to_char(date_trunc('week', COALESCE(${referenceIso}::timestamptz, now()) AT TIME ZONE s.timezone), 'YYYY-MM-DD') AS week,
      to_char(date_trunc('month', COALESCE(${referenceIso}::timestamptz, now()) AT TIME ZONE s.timezone), 'YYYY-MM-DD') AS month
    FROM app.sites s
    WHERE s.organization_id = ${organizationId} AND (${siteFilter}::uuid[] IS NULL OR s.id = ANY(${siteFilter}::uuid[]))`;
  const starts = new Map(sites.map((site) => [site.id, site]));
  const groups = await admin<{ site_id: string; collector: string }[]>`
    SELECT DISTINCT p.collected_site_id AS site_id, p.recorded_by_auth_user_id AS collector
    FROM app.payments p
    WHERE p.organization_id = ${organizationId} AND p.collected_site_id = ANY(${[...starts.keys()]}::uuid[])`;
  const events = await admin<{ site_id: string; collector: string; reversed: boolean; same_day: boolean; day: string; events: string; amount: string }[]>`
    WITH site AS (SELECT id, timezone FROM app.sites WHERE id = ANY(${[...starts.keys()]}::uuid[])),
    event AS (
      SELECT p.collected_site_id AS site_id, p.recorded_by_auth_user_id AS collector, false AS reversed, p.amount_minor AS amount,
        to_char(p.received_at AT TIME ZONE site.timezone, 'YYYY-MM-DD') AS day,
        to_char(r.reversed_at AT TIME ZONE site.timezone, 'YYYY-MM-DD') AS other_day
      FROM app.payments p JOIN site ON site.id = p.collected_site_id
      LEFT JOIN app.payment_reversals r ON r.payment_id = p.id
      WHERE p.organization_id = ${organizationId}
      UNION ALL
      SELECT p.collected_site_id, p.recorded_by_auth_user_id, true, p.amount_minor,
        to_char(r.reversed_at AT TIME ZONE site.timezone, 'YYYY-MM-DD'),
        to_char(p.received_at AT TIME ZONE site.timezone, 'YYYY-MM-DD')
      FROM app.payment_reversals r
      JOIN app.payments p ON p.id = r.payment_id
      JOIN site ON site.id = p.collected_site_id
      WHERE p.organization_id = ${organizationId}
    )
    SELECT site_id, collector, reversed, day, day IS NOT DISTINCT FROM other_day AS same_day,
      count(*)::text AS events, sum(amount)::text AS amount
    FROM event GROUP BY site_id, collector, reversed, day, day IS NOT DISTINCT FROM other_day`;

  const oracle: SummaryOracle = {
    siteIds: [],
    siteNames: new Map(),
    sites: new Map(),
    collectors: new Map(),
    organization: emptyBuckets(),
    groups: groups.length,
  };
  for (const group of groups) {
    if (!oracle.sites.has(group.site_id)) {
      oracle.sites.set(group.site_id, emptyBuckets());
      oracle.siteIds.push(group.site_id);
      oracle.siteNames.set(group.site_id, starts.get(group.site_id)?.name ?? '');
    }
    if (!oracle.collectors.has(group.collector)) oracle.collectors.set(group.collector, emptyBuckets());
  }
  for (const event of events) {
    const start = starts.get(event.site_id);
    if (!start) continue;
    const targets = [oracle.sites.get(event.site_id), oracle.collectors.get(event.collector), oracle.organization];
    for (const period of periods) {
      if (event.day < start[period]) continue;
      for (const target of targets) {
        if (!target) continue;
        const bucket = target[period];
        if (event.reversed) {
          bucket.reversedCount += Number(event.events);
          bucket.reversedAmount += BigInt(event.amount);
          if (!event.same_day) bucket.net -= BigInt(event.amount);
        } else if (!event.same_day) {
          bucket.count += Number(event.events);
          bucket.net += BigInt(event.amount);
        }
      }
    }
  }
  return oracle;
}

type ResponseBucket = { count: unknown; netAmountMinor: unknown; signedNetAmountMinor?: unknown; reversedCount: unknown; reversedAmountMinor: unknown };

function netOf(bucket: ResponseBucket) {
  return String(bucket.signedNetAmountMinor ?? bucket.netAmountMinor);
}

function describe(bucket: Bucket) {
  return `${bucket.count}/${bucket.net}/${bucket.reversedCount}/${bucket.reversedAmount}`;
}

function describeResponse(bucket: ResponseBucket | undefined) {
  return bucket ? `${String(bucket.count)}/${netOf(bucket)}/${String(bucket.reversedCount)}/${String(bucket.reversedAmountMinor)}` : 'missing';
}

type CollectorResponse =
  | ({ kind: 'staff' | 'unknown'; collectorId: string } & Record<(typeof periods)[number], ResponseBucket>)
  | ({ kind: 'viewer' | 'others' } & Record<(typeof periods)[number], ResponseBucket>);

type SummaryResponse = {
  currency?: unknown;
  today: ResponseBucket;
  week: ResponseBucket;
  month: ResponseBucket;
  sites: ({ siteId: string; siteName: string } & Record<(typeof periods)[number], ResponseBucket>)[];
  collectors?: CollectorResponse[];
  assistants: ({ authUserId: string } & Record<(typeof periods)[number], ResponseBucket>)[];
};

export function compareSummary(response: SummaryResponse, oracle: SummaryOracle): string[] {
  const mismatches: string[] = [];
  const check = (label: string, expected: Bucket, actual: ResponseBucket | undefined) => {
    if (describe(expected) !== describeResponse(actual)) mismatches.push(`${label}: expected ${describe(expected)} got ${describeResponse(actual)}`);
  };
  if (response.currency !== 'MAD') mismatches.push('currency is not MAD');
  for (const period of periods) check(`organization.${period}`, oracle.organization[period], response[period]);
  const siteIds = response.sites.map((site) => site.siteId);
  if ([...siteIds].sort().join() !== [...oracle.siteIds].sort().join()) {
    mismatches.push(`sites: expected ${oracle.siteIds.length} visible groups' sites got ${siteIds.length}`);
  }
  for (const site of response.sites) {
    const expected = oracle.sites.get(site.siteId);
    if (!expected) {
      mismatches.push(`site ${site.siteId} is not visible to the actor`);
      continue;
    }
    if (site.siteName !== oracle.siteNames.get(site.siteId)) mismatches.push(`site ${site.siteId} name differs`);
    for (const period of periods) check(`site ${site.siteId}.${period}`, expected[period], site[period]);
  }
  const viewerEntry = response.collectors?.find((entry) => entry.kind === 'viewer');
  const othersEntry = response.collectors?.find((entry) => entry.kind === 'others');
  if (viewerEntry && othersEntry) {
    if (response.assistants.length !== 0) {
      mismatches.push(`staff assistants must be empty, got ${response.assistants.length}`);
    }
    for (const period of periods) {
      const combined: Bucket = {
        count: Number(viewerEntry[period].count) + Number(othersEntry[period].count),
        net: BigInt(netOf(viewerEntry[period])) + BigInt(netOf(othersEntry[period])),
        reversedCount: Number(viewerEntry[period].reversedCount) + Number(othersEntry[period].reversedCount),
        reversedAmount: BigInt(String(viewerEntry[period].reversedAmountMinor)) + BigInt(String(othersEntry[period].reversedAmountMinor)),
      };
      if (describe(oracle.organization[period]) !== describe(combined)) {
        mismatches.push(`staff collectors.${period}: expected ${describe(oracle.organization[period])} got ${describe(combined)}`);
      }
    }
  } else {
    const collectorIds = response.assistants.map((assistant) => assistant.authUserId);
    if ([...collectorIds].sort().join() !== [...oracle.collectors.keys()].sort().join()) {
      mismatches.push(`collectors: expected ${oracle.collectors.size} got ${collectorIds.length}`);
    }
    for (const assistant of response.assistants) {
      const expected = oracle.collectors.get(assistant.authUserId);
      if (!expected) {
        mismatches.push(`collector ${assistant.authUserId} is not expected`);
        continue;
      }
      for (const period of periods) check(`collector ${assistant.authUserId}.${period}`, expected[period], assistant[period]);
    }
  }
  return mismatches;
}

export async function foreignIdentifiers(
  admin: Admin,
  organizationId: string,
  forbiddenSiteIds: readonly string[],
  sections: readonly object[],
): Promise<string[]> {
  const identifiers = uuidsIn(sections);
  if (identifiers.length === 0) return [];
  const rows = await admin<{ id: string }[]>`
    SELECT u.id FROM unnest(${identifiers}::uuid[]) AS u(id)
    WHERE u.id = ANY(${[...forbiddenSiteIds]}::uuid[])
      OR EXISTS (SELECT 1 FROM app.sites x WHERE x.id = u.id AND x.organization_id <> ${organizationId})
      OR EXISTS (SELECT 1 FROM app.customers x WHERE x.id = u.id AND x.organization_id <> ${organizationId})
      OR EXISTS (SELECT 1 FROM app.memberships x WHERE x.id = u.id AND x.organization_id <> ${organizationId})
      OR EXISTS (SELECT 1 FROM app.membership_periods x WHERE x.id = u.id AND x.organization_id <> ${organizationId})
      OR EXISTS (SELECT 1 FROM app.membership_plans x WHERE x.id = u.id AND x.organization_id <> ${organizationId})
      OR EXISTS (SELECT 1 FROM app.payments x WHERE x.id = u.id AND x.organization_id <> ${organizationId})`;
  return rows.map((row) => row.id);
}

export type EffectiveAccess = {
  organizationRole: string | null;
  permissions: string[];
  activeAssignedSites: string[];
  revokedAssignedSites: string[];
  revoked: boolean;
};

export async function effectiveAccess(admin: Admin, organizationId: string, authUserId: string): Promise<EffectiveAccess[]> {
  const memberships = await admin<{ id: string; role: string | null; custom_role_id: string | null; revoked_at: Date | null }[]>`
    SELECT id, role, custom_role_id, revoked_at FROM app.staff_memberships
    WHERE organization_id = ${organizationId} AND auth_user_id = ${authUserId} ORDER BY id`;
  const found: EffectiveAccess[] = [];
  for (const membership of memberships) {
    const permissions = membership.custom_role_id === null ? [] : await admin<{ permission_key: string }[]>`
      SELECT permission_key FROM app.staff_role_permissions WHERE staff_role_id = ${membership.custom_role_id} ORDER BY permission_key`;
    const assignments = await admin<{ site_id: string; revoked_at: Date | null }[]>`
      SELECT site_id, revoked_at FROM app.site_assignments WHERE staff_membership_id = ${membership.id} ORDER BY site_id`;
    found.push({
      organizationRole: membership.role,
      permissions: permissions.map((row) => row.permission_key),
      activeAssignedSites: assignments.filter((row) => row.revoked_at === null).map((row) => row.site_id),
      revokedAssignedSites: assignments.filter((row) => row.revoked_at !== null).map((row) => row.site_id),
      revoked: membership.revoked_at !== null,
    });
  }
  return found;
}

export async function detailIdentifiers(admin: Admin, sections: readonly object[]): Promise<string[]> {
  const identifiers = uuidsIn(sections);
  if (identifiers.length === 0) return [];
  const rows = await admin<{ id: string }[]>`
    SELECT u.id FROM unnest(${identifiers}::uuid[]) AS u(id)
    WHERE EXISTS (SELECT 1 FROM app.customers x WHERE x.id = u.id)
      OR EXISTS (SELECT 1 FROM app.memberships x WHERE x.id = u.id)
      OR EXISTS (SELECT 1 FROM app.membership_periods x WHERE x.id = u.id)
      OR EXISTS (SELECT 1 FROM app.membership_plans x WHERE x.id = u.id)
      OR EXISTS (SELECT 1 FROM app.payments x WHERE x.id = u.id)`;
  return rows.map((row) => row.id);
}
