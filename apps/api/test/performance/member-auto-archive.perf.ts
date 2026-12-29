import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import postgres from 'postgres';
import { expect, it } from 'vitest';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { claimArchiveRun } from '../../src/database/archive-transactions.js';
import type { DatabaseService } from '../../src/database/database.service.js';
import { decideArchive, type ArchiveBatchDecision, type ArchiveWorkItem } from '../../src/member-auto-archive/archive-decision.js';
import { processArchiveBatchDetailed, type ArchiveBatchSummary } from '../../src/member-auto-archive/archive-store.js';
import { runArchiveWorker } from '../../src/member-auto-archive/archive-worker.js';
import { MemberAutoArchiveService } from '../../src/member-auto-archive/member-auto-archive.service.js';
import { MembersReadService } from '../../src/members/members-read.service.js';
import { MembersWriteService } from '../../src/members/members-write.service.js';
import { calendarAnniversary, siteDate } from '../../src/payments/calendar.js';
import { startCustomerPostgres, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { integer } from './perf-config.js';
import { waitForSafeLocalTime } from './perf-seed.js';
import { deterministicId, hostState, percentile, roundMs } from './perf-stats.js';
import { runtimeDatabase } from './perf-support.js';

type Admin = CustomerPostgresHarness['admin'];
type ArchiveClient = {
  client: postgres.Sql;
  takeStatements: () => string[];
};

type StatementCounts = {
  claim: number;
  apply: number;
  gate: number;
  lease: number;
  begin: number;
  commit: number;
  other: number;
  business: number;
  coordination: number;
};

type BatchRecord = {
  result: 'busy' | 'drained' | 'more';
  summary: ArchiveBatchSummary | null;
  durationMs: number;
  statements: string[];
  counts: StatementCounts;
  rssBytes: number;
};

type CounterSnapshot = {
  shared_hit: number;
  shared_read: number;
  temp_written: number | 'unavailable';
  wal_bytes: number | 'unavailable';
};

type CounterDelta = {
  shared_blocks_hit: number | 'unavailable';
  shared_blocks_read: number | 'unavailable';
  temp_blocks_written: number | 'unavailable';
  wal_bytes: number | 'unavailable';
  source: 'pg_stat_statements' | 'pg_stat_database';
};

type ScenarioContext = {
  touchRss: () => void;
};

type ScenarioOutcome = {
  records: BatchRecord[];
  extra?: Record<string, unknown>;
};

type TimingSummary = {
  samples: number;
  p50_ms: number;
  p95_ms: number;
  p99_ms: number;
  max_ms: number;
};

type PlanReport = {
  method: 'auto_explain' | 'manual_extract';
  plan: string;
  seq_scans: string[];
};

const gymCount = 40;
const largestGymIndex = 0;
const batchSize = 25;
const realisticPauseMs = 200;
const rollbackThresholds = { p95Ms: 1000, maxMs: 3000 };

const members = integer('GYMTRACK_PERF_MEMBERS', process.env.GYMTRACK_PERF_MEMBERS, 5000, 2000, 100_000);
const warmupRuns = integer('GYMTRACK_PERF_WARMUP_RUNS', process.env.GYMTRACK_PERF_WARMUP_RUNS, 3, 0, 1000);
const warmRuns = integer('GYMTRACK_PERF_WARM_RUNS', process.env.GYMTRACK_PERF_WARM_RUNS, 15, 1, 1000);
const hostAtStart = hostState();

function gymId(prefix: 'gym' | 'owner', index: number) {
  return deterministicId(`archive-perf:${prefix}:${index}`);
}

function round2(value: number) {
  return Math.round(value * 100) / 100;
}

function timingSummary(values: readonly number[]): TimingSummary | 'unavailable' {
  if (values.length === 0) return 'unavailable';
  const sorted = [...values].sort((left, right) => left - right);
  return {
    samples: sorted.length,
    p50_ms: percentile(sorted, 0.5),
    p95_ms: percentile(sorted, 0.95),
    p99_ms: percentile(sorted, 0.99),
    max_ms: roundMs(sorted[sorted.length - 1] ?? 0),
  };
}

function processPeakRssBytes() {
  const maxRss = process.resourceUsage().maxRSS;
  return process.platform === 'linux' ? maxRss * 1024 : maxRss;
}

function classifyStatements(statements: readonly string[]): StatementCounts {
  let claim = 0;
  let apply = 0;
  let gate = 0;
  let lease = 0;
  let begin = 0;
  let commit = 0;
  let other = 0;
  for (const text of statements) {
    if (/^\s*begin\b/i.test(text)) begin += 1;
    else if (/^\s*commit\b/i.test(text)) commit += 1;
    else if (/private\.claim_member_auto_archive_batch\s*\(/.test(text)) claim += 1;
    else if (/private\.apply_member_auto_archive_batch\s*\(/.test(text)) apply += 1;
    else if (/pg_try_advisory_xact_lock\s*\(\s*804\s*,\s*1\s*\)/.test(text)) gate += 1;
    else if (/INSERT\s+INTO\s+private\.member_auto_archive_lease/i.test(text)) lease += 1;
    else other += 1;
  }
  return { claim, apply, gate, lease, begin, commit, other, business: claim + apply, coordination: gate + lease + begin + commit };
}

function archiveDecisions(membersInBatch: readonly ArchiveWorkItem[], now: Date): ArchiveBatchDecision[] {
  return membersInBatch.map((member) => ({
    organizationId: member.organizationId,
    memberId: member.memberId,
    revision: member.revision,
    ...decideArchive(member, now),
  }));
}

function createArchiveClient(harness: CustomerPostgresHarness): ArchiveClient {
  let captured: string[] = [];
  const client = postgres({
    host: '127.0.0.1',
    port: harness.port,
    database: harness.databaseName,
    user: 'gymtrack_archive',
    max: 1,
    prepare: false,
    fetch_types: false,
    connect_timeout: 3,
    query_timeout: 4,
    onnotice: () => {},
    debug: (_connection: number, text: string) => {
      captured.push(text);
    },
  });
  return {
    client,
    takeStatements: () => {
      const value = captured;
      captured = [];
      return value;
    },
  };
}

async function executeArchiveBatch(
  archive: ArchiveClient,
  owner: string,
  limit: number,
  decide: (batch: readonly ArchiveWorkItem[], now: Date) => ArchiveBatchDecision[] = archiveDecisions,
  beforeProcess?: (tx: postgres.TransactionSql) => Promise<void>,
): Promise<BatchRecord> {
  archive.takeStatements();
  const started = performance.now();
  const outcome = await archive.client.begin(async (tx) => {
    const [gate] = await tx<{ permitted: boolean; acquired: boolean }[]>`
      SELECT current_user = 'gymtrack_archive' AND session_user = current_user
          AND NOT rolsuper AND NOT rolbypassrls AND NOT rolcreaterole AS permitted,
        pg_try_advisory_xact_lock(804, 1) AS acquired,
        set_config('statement_timeout', '3s', true),
        set_config('lock_timeout', '250ms', true),
        set_config('transaction_timeout', '8s', true)
      FROM pg_catalog.pg_roles WHERE rolname = current_user
    `;
    if (gate?.permitted !== true) throw new Error('Invalid archive job identity');
    if (gate.acquired !== true) return { kind: 'busy' as const };
    if (!(await claimArchiveRun(tx, owner))) return { kind: 'busy' as const };
    if (beforeProcess) await beforeProcess(tx);
    const summary = await processArchiveBatchDetailed(tx, limit, decide);
    return { kind: 'processed' as const, summary };
  });
  const durationMs = performance.now() - started;
  const statements = archive.takeStatements();
  const counts = classifyStatements(statements);
  return {
    result: outcome.kind === 'busy' ? 'busy' : outcome.summary.outcome,
    summary: outcome.kind === 'processed' ? outcome.summary : null,
    durationMs,
    statements,
    counts,
    rssBytes: process.memoryUsage().rss,
  };
}

async function runArchiveLoop(
  archive: ArchiveClient,
  owner: string,
  options: {
    maxBatches?: number;
    pauseMs?: number;
    decide?: (batch: readonly ArchiveWorkItem[], now: Date) => ArchiveBatchDecision[];
    beforeProcess?: (tx: postgres.TransactionSql) => Promise<void>;
    onBatch?: () => void;
  } = {},
): Promise<BatchRecord[]> {
  const records: BatchRecord[] = [];
  for (;;) {
    if (options.maxBatches !== undefined && records.length >= options.maxBatches) break;
    const record = await executeArchiveBatch(
      archive,
      owner,
      batchSize,
      options.decide ?? archiveDecisions,
      options.beforeProcess,
    );
    records.push(record);
    options.onBatch?.();
    if (record.result !== 'more') break;
    if (options.maxBatches !== undefined && records.length >= options.maxBatches) break;
    if ((options.pauseMs ?? 0) > 0) await sleep(options.pauseMs);
  }
  return records;
}

async function runRealisticWorker(
  archive: ArchiveClient,
  owner: string,
  onBatch?: () => void,
): Promise<{ outcome: string; records: BatchRecord[] }> {
  const records: BatchRecord[] = [];
  const secret = 'archive-perf-secret';
  const outcome = await runArchiveWorker(
    { method: 'GET', authorization: `Bearer ${secret}` },
    secret,
    async (limit, decide) => {
      const record = await executeArchiveBatch(archive, owner, limit, decide);
      records.push(record);
      onBatch?.();
      return record.result;
    },
  );
  return { outcome, records };
}

async function seedDataset(admin: Admin, memberCount: number) {
  const largestMembers = Math.ceil(memberCount * 0.25);
  const activeLimit = 20 * Math.min(Math.floor(memberCount / 20), Math.max(0, memberCount - 2000));
  await admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`TRUNCATE app.organizations CASCADE`;
    await sql`TRUNCATE private.member_auto_archive_lease RESTART IDENTITY`;
    await sql`CREATE FUNCTION pg_temp.perf_uuid(seed text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
      SELECT (substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3)
        || '-a' || substr(h, 18, 3) || '-' || substr(h, 21, 12))::uuid
      FROM (SELECT md5(seed) AS h) hashed
    $$`;
    await sql`INSERT INTO auth.users(id)
      SELECT pg_temp.perf_uuid('archive-perf:owner:' || g) FROM generate_series(0, ${gymCount - 1}) g`;
    await sql`INSERT INTO app.organizations(id, name, slug, status, timezone)
      SELECT pg_temp.perf_uuid('archive-perf:gym:' || g), 'Archive Perf Gym ' || g,
        'archive-perf-gym-' || g, 'active', 'Africa/Casablanca'
      FROM generate_series(0, ${gymCount - 1}) g`;
    await sql`INSERT INTO app.sites(id, organization_id, name, timezone)
      SELECT pg_temp.perf_uuid('archive-perf:site:' || g), pg_temp.perf_uuid('archive-perf:gym:' || g),
        'Archive Perf Site ' || g, 'Africa/Casablanca'
      FROM generate_series(0, ${gymCount - 1}) g`;
    await sql`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
      SELECT pg_temp.perf_uuid('archive-perf:plan:' || g), pg_temp.perf_uuid('archive-perf:gym:' || g),
        'Monthly', 1, 250
      FROM generate_series(0, ${gymCount - 1}) g`;
    await sql`INSERT INTO app.staff_memberships(organization_id, auth_user_id, role)
      SELECT pg_temp.perf_uuid('archive-perf:gym:' || g), pg_temp.perf_uuid('archive-perf:owner:' || g), 'owner'
      FROM generate_series(0, ${gymCount - 1}) g`;
    await sql`CREATE TEMP TABLE perf_archive_members ON COMMIT DROP AS
      SELECT n, gym_idx,
        pg_temp.perf_uuid('archive-perf:customer:' || n) AS customer_id,
        pg_temp.perf_uuid('archive-perf:gym:' || gym_idx) AS org_id,
        pg_temp.perf_uuid('archive-perf:site:' || gym_idx) AS site_id,
        pg_temp.perf_uuid('archive-perf:plan:' || gym_idx) AS plan_id,
        pg_temp.perf_uuid('archive-perf:owner:' || gym_idx) AS owner_id,
        row_number() OVER (PARTITION BY gym_idx ORDER BY n) AS local_index
      FROM (
        SELECT n, CASE WHEN n <= ${largestMembers} THEN 0
          ELSE 1 + ((n - ${largestMembers} - 1) % ${gymCount - 1}) END AS gym_idx
        FROM generate_series(1, ${memberCount}) n
      ) assigned`;
    await sql`INSERT INTO app.customers(id, organization_id, site_id, full_name, first_name, last_name,
        status, member_code, created_at, updated_at)
      SELECT customer_id, org_id, site_id, 'Archive Perf ' || n, 'Archive', 'Perf ' || n,
        'active', (99 + local_index)::integer,
        now() - interval '800 days' + ((n % 300) * interval '1 day'), now()
      FROM perf_archive_members
      ORDER BY n`;
    await sql`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id,
        start_date, end_date, status, price_minor, interval_months, currency, calendar_rule_id)
      SELECT pg_temp.perf_uuid('archive-perf:membership:' || m.n), m.org_id, m.site_id, m.customer_id, m.plan_id,
        CASE WHEN m.n <= ${activeLimit} AND m.n % 20 = 0
          THEN (now() AT TIME ZONE 'Africa/Casablanca')::date - 45 - (m.n % 30)
          ELSE (now() AT TIME ZONE 'Africa/Casablanca')::date - 240 - (m.n % 120) - 30 END,
        CASE WHEN m.n <= ${activeLimit} AND m.n % 20 = 0
          THEN (now() AT TIME ZONE 'Africa/Casablanca')::date + 30 + (m.n % 30)
          ELSE (now() AT TIME ZONE 'Africa/Casablanca')::date - 240 - (m.n % 120) END,
        CASE WHEN m.n <= ${activeLimit} AND m.n % 20 = 0 THEN 'active' ELSE 'expired' END,
        25000, 1, 'MAD', 'calendar_anniversary_v1'
      FROM perf_archive_members m`;
    await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      SELECT pg_temp.perf_uuid('archive-perf:period:' || m.n), m.org_id, m.site_id, m.customer_id,
        pg_temp.perf_uuid('archive-perf:membership:' || m.n),
        ms.start_date, ms.start_date + 31, ms.start_date, 25000, 'expected'
      FROM perf_archive_members m
      JOIN app.memberships ms ON ms.id = pg_temp.perf_uuid('archive-perf:membership:' || m.n)`;
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor,
        received_at, recorded_at, recorded_by_auth_user_id, collected_site_id)
      SELECT pg_temp.perf_uuid('archive-perf:payment:' || m.n), m.org_id,
        pg_temp.perf_uuid('archive-perf:period:' || m.n), 25000,
        (ms.start_date + 2)::timestamp AT TIME ZONE 'Africa/Casablanca',
        (ms.start_date + 2)::timestamp AT TIME ZONE 'Africa/Casablanca',
        m.owner_id, m.site_id
      FROM perf_archive_members m
      JOIN app.memberships ms ON ms.id = pg_temp.perf_uuid('archive-perf:membership:' || m.n)
      WHERE m.n % 10 < 7`;
    await sql`INSERT INTO private.member_code_counters(organization_id, last_code)
      SELECT organization_id, max(member_code) FROM app.customers GROUP BY organization_id
      ON CONFLICT (organization_id) DO UPDATE SET last_code = EXCLUDED.last_code`;
  });
  await admin`ANALYZE`;
}

async function resetArchiveState(admin: Admin) {
  await admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`TRUNCATE private.member_auto_archive_work, private.member_auto_archive_lease,
      private.member_auto_archive_digests, app.member_archive_events, app.staff_notifications,
      private.audit_events RESTART IDENTITY CASCADE`;
    await sql`UPDATE app.customers SET archived_at = NULL WHERE archived_at IS NOT NULL`;
  });
}

async function seedLease(admin: Admin) {
  await admin`
    INSERT INTO private.member_auto_archive_lease(
      singleton, owner_id, expires_at, scan_after, epoch_started_at, last_batch_at
    ) VALUES (
      true, gen_random_uuid(), now() - interval '1 minute',
      (SELECT coalesce(max(member_number), 0) FROM app.customers),
      now() - interval '30 days', now() - interval '1 hour'
    )
    ON CONFLICT (singleton) DO UPDATE SET
      owner_id = excluded.owner_id,
      expires_at = excluded.expires_at,
      scan_after = excluded.scan_after,
      epoch_started_at = excluded.epoch_started_at,
      last_batch_at = excluded.last_batch_at
  `;
}

async function countCustomers(admin: Admin) {
  const [row] = await admin<{ count: number }[]>`SELECT count(*)::int AS count FROM app.customers`;
  return row?.count ?? 0;
}

async function countLapsed(admin: Admin, organizationId?: string) {
  const [row] = await admin<{ count: number }[]>`
    SELECT count(*)::int AS count
    FROM app.customers c
    JOIN app.memberships m ON m.organization_id = c.organization_id AND m.customer_id = c.id
    WHERE m.status = 'expired'
      AND (${organizationId ?? null}::uuid IS NULL OR c.organization_id = ${organizationId ?? null}::uuid)`;
  return row?.count ?? 0;
}

async function countDueWork(admin: Admin) {
  const [row] = await admin<{ count: number }[]>`
    SELECT count(*)::int AS count FROM private.member_auto_archive_work WHERE next_action_at <= now()`;
  return row?.count ?? 0;
}

async function seedAllTrackedFuture(admin: Admin) {
  await admin`
    WITH ranked AS (
      SELECT c.organization_id, c.id AS customer_id,
        row_number() OVER (ORDER BY c.member_number) AS rn
      FROM app.customers c
    )
    INSERT INTO private.member_auto_archive_work(organization_id, customer_id, revision, next_action_at)
    SELECT organization_id, customer_id, gen_random_uuid(),
      now() + interval '30 days' + (rn::double precision * interval '1 minute')
    FROM ranked
    ON CONFLICT (organization_id, customer_id) DO NOTHING`;
}

async function seedArchiveDue(
  admin: Admin,
  offset: number,
  count: number,
  options: {
    noticeDaysAgo: number;
    dueOffsetMs: number;
    organizationId?: string;
    excludeOrganizationId?: string;
    skipExisting?: boolean;
  },
) {
  if (count < 1) return;
  await admin`
    WITH ranked AS (
      SELECT c.organization_id, c.id AS customer_id, m.end_date,
        row_number() OVER (ORDER BY c.member_number) AS rn
      FROM app.customers c
      JOIN app.memberships m ON m.organization_id = c.organization_id AND m.customer_id = c.id
      WHERE m.status = 'expired'
        AND (${options.organizationId ?? null}::uuid IS NULL OR c.organization_id = ${options.organizationId ?? null}::uuid)
        AND (${options.excludeOrganizationId ?? null}::uuid IS NULL
          OR c.organization_id <> ${options.excludeOrganizationId ?? null}::uuid)
        AND (
          ${options.skipExisting === true}::boolean = false
          OR NOT EXISTS (
            SELECT 1 FROM private.member_auto_archive_work existing
            WHERE existing.organization_id = c.organization_id AND existing.customer_id = c.id
          )
        )
    ), picked AS (
      SELECT organization_id, customer_id, end_date, rn,
        gen_random_uuid() AS revision,
        now() + (${options.dueOffsetMs}::double precision * interval '1 millisecond')
          + ((rn - ${offset}::int)::double precision * interval '1 millisecond') AS next_action_at,
        now() - (${options.noticeDaysAgo}::double precision * interval '1 day') AS notice_delivered_at
      FROM ranked
      WHERE rn > ${offset}::int AND rn <= ${offset + count}::int
    )
    INSERT INTO private.member_auto_archive_work(
      organization_id, customer_id, revision, next_action_at,
      notice_revision, notice_delivered_at, notice_anchor_on, notice_reason
    )
    SELECT organization_id, customer_id, revision, next_action_at,
      revision, notice_delivered_at, end_date, 'coverage_ended'
    FROM picked
    ON CONFLICT (organization_id, customer_id) DO UPDATE SET
      revision = excluded.revision,
      next_action_at = excluded.next_action_at,
      kept_on = NULL,
      notice_revision = excluded.notice_revision,
      notice_delivered_at = excluded.notice_delivered_at,
      notice_anchor_on = excluded.notice_anchor_on,
      notice_reason = excluded.notice_reason`;
}

async function seedNoticeDue(
  admin: Admin,
  offset: number,
  count: number,
  options: { dueOffsetMs: number; organizationId?: string },
) {
  if (count < 1) return;
  await admin`
    WITH ranked AS (
      SELECT c.organization_id, c.id AS customer_id,
        row_number() OVER (ORDER BY c.member_number) AS rn
      FROM app.customers c
      JOIN app.memberships m ON m.organization_id = c.organization_id AND m.customer_id = c.id
      WHERE m.status = 'expired'
        AND (${options.organizationId ?? null}::uuid IS NULL OR c.organization_id = ${options.organizationId ?? null}::uuid)
    ), picked AS (
      SELECT organization_id, customer_id,
        gen_random_uuid() AS revision,
        now() + (${options.dueOffsetMs}::double precision * interval '1 millisecond')
          + ((rn - ${offset}::int)::double precision * interval '1 millisecond') AS next_action_at
      FROM ranked
      WHERE rn > ${offset}::int AND rn <= ${offset + count}::int
    )
    INSERT INTO private.member_auto_archive_work(organization_id, customer_id, revision, next_action_at)
    SELECT organization_id, customer_id, revision, next_action_at FROM picked
    ON CONFLICT (organization_id, customer_id) DO UPDATE SET
      revision = excluded.revision,
      next_action_at = excluded.next_action_at,
      kept_on = NULL,
      notice_revision = NULL,
      notice_delivered_at = NULL,
      notice_anchor_on = NULL,
      notice_reason = NULL`;
}

async function seedUpcoming(
  admin: Admin,
  offset: number,
  count: number,
  options: { noticedDaysAgo: number; organizationId?: string; skipExisting?: boolean },
) {
  if (count < 1) return;
  await admin`
    WITH ranked AS (
      SELECT c.organization_id, c.id AS customer_id, m.end_date,
        row_number() OVER (ORDER BY c.member_number) AS rn
      FROM app.customers c
      JOIN app.memberships m ON m.organization_id = c.organization_id AND m.customer_id = c.id
      WHERE m.status = 'expired'
        AND (${options.organizationId ?? null}::uuid IS NULL OR c.organization_id = ${options.organizationId ?? null}::uuid)
        AND (
          ${options.skipExisting === true}::boolean = false
          OR NOT EXISTS (
            SELECT 1 FROM private.member_auto_archive_work existing
            WHERE existing.organization_id = c.organization_id AND existing.customer_id = c.id
          )
        )
    ), picked AS (
      SELECT organization_id, customer_id, end_date, rn,
        gen_random_uuid() AS revision,
        now() - (${options.noticedDaysAgo}::double precision * interval '1 day') AS notice_delivered_at,
        now() - (${options.noticedDaysAgo}::double precision * interval '1 day') + interval '169 hours' AS next_action_at
      FROM ranked
      WHERE rn > ${offset}::int AND rn <= ${offset + count}::int
    )
    INSERT INTO private.member_auto_archive_work(
      organization_id, customer_id, revision, next_action_at,
      notice_revision, notice_delivered_at, notice_anchor_on, notice_reason
    )
    SELECT organization_id, customer_id, revision, next_action_at,
      revision, notice_delivered_at, end_date, 'coverage_ended'
    FROM picked
    ON CONFLICT (organization_id, customer_id) DO UPDATE SET
      revision = excluded.revision,
      next_action_at = excluded.next_action_at,
      kept_on = NULL,
      notice_revision = excluded.notice_revision,
      notice_delivered_at = excluded.notice_delivered_at,
      notice_anchor_on = excluded.notice_anchor_on,
      notice_reason = excluded.notice_reason`;
}

async function unpaidFingerprint(admin: Admin) {
  const [row] = await admin<{
    periods_count: number;
    periods_total: string;
    periods_digest: string;
    payments_count: number;
    payments_total: string;
  }[]>`
    SELECT
      (SELECT count(*)::int FROM app.membership_periods WHERE status = 'expected') AS periods_count,
      (SELECT coalesce(sum(price_minor), 0)::text FROM app.membership_periods WHERE status = 'expected') AS periods_total,
      (SELECT md5(coalesce(string_agg(id::text || ':' || status || ':' || price_minor::text, ',' ORDER BY id), ''))
        FROM app.membership_periods WHERE status = 'expected') AS periods_digest,
      (SELECT count(*)::int FROM app.payments) AS payments_count,
      (SELECT coalesce(sum(amount_minor), 0)::text FROM app.payments) AS payments_total`;
  return row;
}

async function archiveIntegrity(admin: Admin, expectedArchived: number) {
  const [row] = await admin<{
    events: number;
    distinct_members: number;
    archived_customers: number;
    duplicate_events: number;
  }[]>`
    SELECT
      count(*)::int AS events,
      count(DISTINCT e.customer_id)::int AS distinct_members,
      (SELECT count(*)::int FROM app.customers WHERE archived_at IS NOT NULL) AS archived_customers,
      (SELECT count(*)::int FROM (
        SELECT customer_id FROM app.member_archive_events
        WHERE origin = 'automatic' AND action = 'archived'
        GROUP BY customer_id HAVING count(*) > 1
      ) duplicates) AS duplicate_events
    FROM app.member_archive_events e
    WHERE e.origin = 'automatic' AND e.action = 'archived'`;
  expect(row?.duplicate_events ?? 0).toBe(0);
  expect(row?.events ?? 0).toBe(row?.distinct_members ?? -1);
  expect(row?.archived_customers ?? 0).toBe(row?.events ?? -1);
  expect(row?.events ?? 0).toBe(expectedArchived);
  return row;
}

async function snapshotCounters(admin: Admin, statistics: boolean): Promise<CounterSnapshot> {
  if (statistics) {
    const [row] = await admin<{
      shared_hit: string;
      shared_read: string;
      temp_written: string;
      wal_bytes: string;
    }[]>`
      SELECT coalesce(sum(shared_blks_hit), 0)::text AS shared_hit,
        coalesce(sum(shared_blks_read), 0)::text AS shared_read,
        coalesce(sum(temp_blks_written), 0)::text AS temp_written,
        coalesce(sum(wal_bytes), 0)::text AS wal_bytes
      FROM pg_stat_statements
      WHERE userid IN ('gymtrack_archive'::regrole, 'gymtrack_runtime'::regrole)`;
    return {
      shared_hit: Number(row?.shared_hit ?? 0),
      shared_read: Number(row?.shared_read ?? 0),
      temp_written: Number(row?.temp_written ?? 0),
      wal_bytes: Number(row?.wal_bytes ?? 0),
    };
  }
  const [row] = await admin<{ shared_hit: string; shared_read: string }[]>`
    SELECT blks_hit::text AS shared_hit, blks_read::text AS shared_read
    FROM pg_stat_database WHERE datname = current_database()`;
  return {
    shared_hit: Number(row?.shared_hit ?? 0),
    shared_read: Number(row?.shared_read ?? 0),
    temp_written: 'unavailable',
    wal_bytes: 'unavailable',
  };
}

function counterDelta(before: CounterSnapshot, after: CounterSnapshot, statistics: boolean): CounterDelta {
  return {
    shared_blocks_hit: after.shared_hit - before.shared_hit,
    shared_blocks_read: after.shared_read - before.shared_read,
    temp_blocks_written: after.temp_written === 'unavailable' || before.temp_written === 'unavailable'
      ? 'unavailable' : after.temp_written - before.temp_written,
    wal_bytes: after.wal_bytes === 'unavailable' || before.wal_bytes === 'unavailable'
      ? 'unavailable' : after.wal_bytes - before.wal_bytes,
    source: statistics ? 'pg_stat_statements' : 'pg_stat_database',
  };
}

function startWaitSampler(observer: Admin) {
  const counts: Record<string, number> = {};
  let stopRequested = false;
  let failed = false;
  const loop = (async () => {
    while (!stopRequested) {
      try {
        const rows = await observer<{ wait_event_type: string | null; wait_event: string | null }[]>`
          SELECT wait_event_type, wait_event
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND usename IN ('gymtrack_archive', 'gymtrack_runtime')
            AND state <> 'idle'
            AND wait_event_type IS NOT NULL AND wait_event IS NOT NULL
            AND NOT (wait_event_type = 'Client' AND wait_event = 'ClientRead')`;
        for (const row of rows) {
          if (!row.wait_event_type || !row.wait_event) continue;
          const key = `${row.wait_event_type}:${row.wait_event}`;
          counts[key] = (counts[key] ?? 0) + 1;
        }
      } catch {
        failed = true;
        break;
      }
      await sleep(10);
    }
  })();
  return async () => {
    stopRequested = true;
    await loop;
    return failed ? 'unavailable' as const : counts;
  };
}

type VerifyScenario = (outcome: ScenarioOutcome) => Promise<Record<string, unknown>> | Record<string, unknown>;

async function measureScenario(
  name: string,
  description: string,
  admin: Admin,
  observer: Admin,
  statistics: boolean,
  run: (context: ScenarioContext) => Promise<ScenarioOutcome>,
  verify?: VerifyScenario,
) {
  const unpaidBefore = await unpaidFingerprint(admin);
  const countersBefore = await snapshotCounters(admin, statistics);
  const rssStart = process.memoryUsage().rss;
  let rssPeak = rssStart;
  const touchRss = () => {
    const rss = process.memoryUsage().rss;
    if (rss > rssPeak) rssPeak = rss;
  };
  const stopSampler = startWaitSampler(observer);
  const started = performance.now();
  let outcome: ScenarioOutcome;
  try {
    outcome = await run({ touchRss });
  } finally {
    await stopSampler();
  }
  const wallMs = performance.now() - started;
  const waitEvents = await stopSampler();
  touchRss();
  const countersAfter = await snapshotCounters(admin, statistics);
  const unpaidAfter = await unpaidFingerprint(admin);
  const counters = counterDelta(countersBefore, countersAfter, statistics);
  const processed = outcome.records.filter((record) => record.result !== 'busy');
  const busy = outcome.records.filter((record) => record.result === 'busy');
  const batchDurations = processed.map((record) => record.durationMs);
  const batchMs = timingSummary(batchDurations);
  const claimed = processed.reduce((sum, record) => sum + (record.summary?.claimed ?? 0), 0);
  const deferred = processed.reduce((sum, record) => sum + (record.summary?.deferred ?? 0), 0);
  const membersProcessed = processed.reduce(
    (sum, record) => sum + (record.summary?.claimed ?? 0) - (record.summary?.deferred ?? 0),
    0,
  );
  const archived = processed.reduce((sum, record) => sum + (record.summary?.archived ?? 0), 0);
  const noticed = processed.reduce((sum, record) => sum + (record.summary?.noticed ?? 0), 0);
  const waiting = processed.reduce((sum, record) => sum + (record.summary?.waiting ?? 0), 0);
  const requeued = processed.reduce((sum, record) => sum + (record.summary?.requeued ?? 0), 0);
  const perBatch = (value: number) => processed.length > 0 ? round2(value / processed.length) : 'unavailable';
  const sumCounts = (key: keyof StatementCounts) => processed.reduce((sum, record) => sum + record.counts[key], 0);
  const clientStatements = processed.length > 0 ? {
    batches: processed.length,
    business: {
      per_batch: perBatch(sumCounts('business')),
      claim: perBatch(sumCounts('claim')),
      apply: perBatch(sumCounts('apply')),
    },
    coordination: {
      per_batch: perBatch(sumCounts('coordination')),
      gate: perBatch(sumCounts('gate')),
      lease: perBatch(sumCounts('lease')),
      begin: perBatch(sumCounts('begin')),
      commit: perBatch(sumCounts('commit')),
    },
    other: perBatch(sumCounts('other')),
    busy_attempts: busy.length,
  } : 'unavailable';
  for (const record of processed) {
    expect(record.counts.business, `${name} business statements per batch`).toBe(2);
  }
  if (batchMs !== 'unavailable') {
    expect(batchMs.p95_ms, `${name} batch p95`).toBeLessThan(rollbackThresholds.p95Ms);
    expect(batchMs.max_ms, `${name} batch max`).toBeLessThanOrEqual(rollbackThresholds.maxMs);
  }
  if (counters.temp_blocks_written !== 'unavailable') {
    expect(counters.temp_blocks_written, `${name} temp blocks written`).toBe(0);
  }
  expect(unpaidAfter, `${name} unpaid amounts and payments`).toEqual(unpaidBefore);
  const verified = verify ? await verify(outcome) : {};
  const processPeakRss = processPeakRssBytes();
  const report: Record<string, unknown> = {
    scenario: name,
    description,
    batches: processed.length,
    busy_attempts: busy.length,
    members_processed: membersProcessed,
    members_claimed: claimed,
    deferred,
    archived,
    noticed,
    waiting,
    requeued,
    wall_ms: roundMs(wallMs),
    throughput_members_per_s: processed.length > 0 && wallMs > 0
      ? round2(membersProcessed / (wallMs / 1000)) : 'unavailable',
    batch_ms: batchMs,
    client_statements_per_batch: clientStatements,
    node_peak_rss_bytes: Math.max(rssPeak, processPeakRss),
    node_sampled_peak_rss_bytes: rssPeak,
    node_rss_start_bytes: rssStart,
    node_process_peak_rss_bytes: processPeakRss,
    shared_blocks_hit: counters.shared_blocks_hit,
    shared_blocks_read: counters.shared_blocks_read,
    temp_blocks_written: counters.temp_blocks_written,
    wal_bytes: counters.wal_bytes,
    counter_source: counters.source,
    wait_events: waitEvents,
    ...(outcome.extra ?? {}),
    ...verified,
  };
  process.stdout.write(`ARCHIVE_PERF ${JSON.stringify(report)}\n`);
  return report;
}

function formatValue(value: unknown): string {
  if (value === 'unavailable') return 'unavailable';
  if (value === null || value === undefined) return 'unavailable';
  if (typeof value === 'number') return String(round2(value));
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.length === 0 ? '{}' : value.join('; ');
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    return entries.length === 0 ? '{}' : entries.map(([key, entry]) => `${key}=${String(entry)}`).join('; ');
  }
  return String(value);
}

function statementsValue(report: Record<string, unknown>): string {
  const value = report.client_statements_per_batch;
  if (!value || typeof value !== 'object') return 'unavailable';
  const statements = value as Record<string, Record<string, unknown> | number>;
  const business = statements.business as Record<string, unknown> | undefined;
  const coordination = statements.coordination as Record<string, unknown> | undefined;
  if (!business || !coordination) return 'unavailable';
  return `business ${business.per_batch} (claim ${business.claim}, apply ${business.apply}); coordination ${coordination.per_batch} (gate ${coordination.gate}, lease ${coordination.lease}, begin ${coordination.begin}, commit ${coordination.commit})`;
}

function markdownTable(reports: Record<string, unknown>[]) {
  const header = '| Scenario | Batches | Members | Throughput/s | Batch p50/p95/max ms | Statements/batch | Node peak RSS MiB | Shared hit/read | Temp written | WAL bytes | Deferred | Wait events |';
  const divider = '| --- | ---: | ---: | ---: | --- | --- | ---: | --- | ---: | ---: | ---: | --- |';
  const rows = reports.map((report) => {
    const batchMs = report.batch_ms;
    const batchText = batchMs && typeof batchMs === 'object'
      ? `${(batchMs as Record<string, unknown>).p50_ms}/${(batchMs as Record<string, unknown>).p95_ms}/${(batchMs as Record<string, unknown>).max_ms}`
      : 'unavailable';
    const rss = typeof report.node_peak_rss_bytes === 'number'
      ? round2(report.node_peak_rss_bytes / (1024 * 1024)) : 'unavailable';
    return `| ${String(report.scenario)} | ${formatValue(report.batches)} | ${formatValue(report.members_processed)} | ${formatValue(report.throughput_members_per_s)} | ${batchText} | ${statementsValue(report)} | ${rss} | ${formatValue(report.shared_blocks_hit)}/${formatValue(report.shared_blocks_read)} | ${formatValue(report.temp_blocks_written)} | ${formatValue(report.wal_bytes)} | ${formatValue(report.deferred)} | ${formatValue(report.wait_events)} |`;
  });
  return [header, divider, ...rows].join('\n');
}

function cteBody(definition: string, name: string) {
  const marker = `${name} AS (`;
  const start = definition.indexOf(marker);
  if (start < 0) throw new Error(`Missing function CTE ${name}`);
  const open = start + marker.length - 1;
  let depth = 0;
  let inQuote = false;
  for (let index = open; index < definition.length; index += 1) {
    const character = definition.charAt(index);
    if (inQuote) {
      if (character === "'") {
        if (definition.charAt(index + 1) === "'") index += 1;
        else inQuote = false;
      }
      continue;
    }
    if (character === "'") {
      inQuote = true;
      continue;
    }
    if (character === '(') depth += 1;
    else if (character === ')') {
      depth -= 1;
      if (depth === 0) return definition.slice(open + 1, index);
    }
  }
  throw new Error(`Unbalanced function CTE ${name}`);
}

async function explainSql(admin: Admin, sql: string) {
  return admin.begin(async (tx) => {
    const rows = await tx.unsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (ANALYZE, BUFFERS) ${sql}`);
    return rows.map((row) => row['QUERY PLAN']).join('\n');
  });
}

function seqScansIn(plan: string) {
  return [...new Set(
    [...plan.matchAll(
      /\b(?:Parallel\s+)?Seq Scan on\s+(?:"?app"?\.)?"?(customers|memberships|payments|membership_periods)"?\b/gi,
    )].map((match) => match[0]),
  )];
}

async function captureManualPlans(admin: Admin, largestOrganizationId: string) {
  const [claimDefRow] = await admin<{ def: string }[]>`
    SELECT pg_get_functiondef('private.claim_member_auto_archive_batch(integer)'::regprocedure) AS def`;
  const [upcomingDefRow] = await admin<{ def: string }[]>`
    SELECT pg_get_functiondef('private.member_auto_archive_upcoming(uuid,integer,timestamptz,uuid)'::regprocedure) AS def`;
  const claimDef = claimDefRow?.def;
  const upcomingDef = upcomingDefRow?.def;
  if (!claimDef || !upcomingDef) throw new Error('Missing archive function definitions');
  const dueStart = claimDef.indexOf('SELECT COALESCE(array_agg(organization_id ORDER BY next_action_at');
  const dueEnd = claimDef.indexOf(') due;', dueStart);
  if (dueStart < 0 || dueEnd < 0) throw new Error('Missing due selection statement');
  const dueSql = claimDef.slice(dueStart, dueEnd + ') due'.length)
    .replace(/\bINTO\s+v_due_orgs,\s*v_due_customers\b/i, '')
    .replace(/\bv_now\b/g, 'now()')
    .replace(/\bp_limit\b/g, '25');
  const cursorStart = claimDef.indexOf('WITH bounded AS (', dueEnd);
  const cursorEnd = claimDef.indexOf('WHERE old_ok', cursorStart);
  if (cursorStart < 0 || cursorEnd < 0) throw new Error('Missing cursor scan statement');
  const cursorSql = claimDef.slice(cursorStart, cursorEnd + 'WHERE old_ok'.length)
    .replace(/\bINTO\s+v_scan_customers,\s*v_scan_orgs,\s*v_last_member_number\b/i, '')
    .replace(/\bv_scan_after\b/g, '0')
    .replace(/\bv_rest\b/g, '25')
    .replace(/\bv_now\b/g, 'now()');
  const candidateRows = await admin<{ organization_id: string; customer_id: string }[]>`
    SELECT organization_id, customer_id
    FROM private.member_auto_archive_work
    WHERE next_action_at <= now()
    ORDER BY next_action_at, organization_id, customer_id
    LIMIT 25`;
  if (candidateRows.length === 0) throw new Error('No due candidates for plan capture');
  const values = candidateRows
    .map((row, index) => `('${row.organization_id}'::uuid, '${row.customer_id}'::uuid, ${index + 1})`)
    .join(', ');
  const candidateCte = `candidate(organization_id, customer_id, ord) AS (VALUES ${values})`;
  const workCte = `work AS (
    SELECT w.organization_id, w.customer_id, w.revision, w.kept_on,
      w.notice_revision, w.notice_delivered_at, w.notice_anchor_on,
      (w.organization_id IS NOT NULL AND w.notice_revision IS NOT NULL
        AND w.notice_revision = w.revision
        AND w.notice_delivered_at >= now() - interval '30 days') AS notice_valid
    FROM private.member_auto_archive_work w
    JOIN candidate c ON c.organization_id = w.organization_id AND c.customer_id = w.customer_id
  )`;
  const coverageSql = `WITH ${candidateCte}, coverage AS (${cteBody(claimDef, 'coverage')}) SELECT * FROM coverage`;
  const returnedSql = `WITH ${candidateCte}, returned AS (${cteBody(claimDef, 'returned')}) SELECT * FROM returned`;
  const paidSql = `WITH ${candidateCte}, ${workCte}, paid AS (${cteBody(claimDef, 'paid')}) SELECT * FROM paid`;
  const workBody = cteBody(claimDef, 'work')
    .replace(/\bv_epoch_started_at\b/g, "(now() - interval '30 days')");
  const selectStart = claimDef.indexOf('SELECT jsonb_build_object(', claimDef.indexOf('paid AS ('));
  const selectEnd = claimDef.indexOf('RETURN v_result;', selectStart);
  if (selectStart < 0 || selectEnd < 0) throw new Error('Missing claim enrichment statement');
  const selectTail = claimDef.slice(selectStart, selectEnd)
    .replace(/\n\s*INTO\s+v_result\s*/i, '\n')
    .replace(/\bv_now\b/g, 'now()')
    .replace(/\bv_previous_batch_at\b/g, 'NULL::timestamptz')
    .replace(/\bv_claimed\b/g, String(candidateRows.length))
    .replace(/\bv_deferred_count\b/g, '0')
    .replace(/;\s*$/, '');
  const enrichmentSql = `WITH ${candidateCte}, work AS (${workBody}),
    coverage AS (${cteBody(claimDef, 'coverage')}),
    returned AS (${cteBody(claimDef, 'returned')}),
    paid AS (${cteBody(claimDef, 'paid')})
    ${selectTail}`;
  const upcomingStart = upcomingDef.indexOf('WITH noticed AS (');
  const upcomingEnd = upcomingDef.indexOf('INTO v_total', upcomingStart);
  if (upcomingStart < 0 || upcomingEnd < 0) throw new Error('Missing upcoming list statement');
  const upcomingSql = upcomingDef.slice(upcomingStart, upcomingEnd).trim()
    .replace(/\bp_organization_id\b/g, `'${largestOrganizationId}'::uuid`)
    .replace(/\bp_limit\b/g, '25')
    .replace(/\bp_after_at\b/g, 'NULL::timestamptz')
    .replace(/\bp_after_id\b/g, 'NULL::uuid')
    .replace(/\bv_after_date\b/g, 'NULL::date');
  const raws: Record<string, string> = {
    due_selection: await explainSql(admin, dueSql),
    cursor_scan: await explainSql(admin, cursorSql),
    coverage: await explainSql(admin, coverageSql),
    returned: await explainSql(admin, returnedSql),
    paid: await explainSql(admin, paidSql),
    claim_enrichment: await explainSql(admin, enrichmentSql),
    upcoming: await explainSql(admin, upcomingSql),
  };
  return Object.fromEntries(
    Object.entries(raws).map(([name, plan]) => [name, {
      method: 'manual_extract' as const,
      plan: plan.trim().slice(0, 60_000),
      raw: plan,
      seq_scans: seqScansIn(plan),
    }]),
  ) as Record<string, PlanReport & { raw: string }>;
}

async function captureAutoExplain(
  admin: Admin,
  harness: CustomerPostgresHarness,
  largest: { orgId: string; ownerId: string },
) {
  const settings: readonly (readonly [string, string])[] = [
    ['auto_explain.log_min_duration', '0'],
    ['auto_explain.log_analyze', 'on'],
    ['auto_explain.log_buffers', 'on'],
    ['auto_explain.log_timing', 'on'],
    ['auto_explain.log_format', 'text'],
    ['auto_explain.log_nested_statements', 'on'],
    ['auto_explain.log_parameter_max_length', '0'],
  ];
  const roles = ['gymtrack_archive', 'gymtrack_runtime'] as const;
  try {
    await admin.unsafe(`LOAD 'auto_explain'`);
  } catch {
    return { status: 'unavailable' as const, plans: {} as Record<string, PlanReport & { raw: string }> };
  }
  try {
    for (const role of roles) {
      await admin.unsafe(`ALTER ROLE ${role} SET session_preload_libraries = 'auto_explain'`);
      for (const [setting, value] of settings) {
        await admin.unsafe(`ALTER ROLE ${role} SET ${setting} = '${value}'`);
      }
    }
    const [directoryRow] = await admin<{ data_directory: string }[]>`SHOW data_directory`;
    if (!directoryRow) throw new Error('Missing PostgreSQL data directory');
    const logPath = join(dirname(directoryRow.data_directory), 'server.log');
    const before = readFileSync(logPath, 'utf8').length;
    const archive = createArchiveClient(harness);
    try {
      await executeArchiveBatch(archive, randomUUID(), batchSize, archiveDecisions);
    } finally {
      await archive.client.end({ timeout: 5 });
    }
    const database = runtimeDatabase(harness);
    try {
      const config = new ConfigService({ AUTO_ARCHIVE_ENABLED: 'true' });
      await new MemberAutoArchiveService(database, config)
        .upcoming({ id: largest.ownerId }, largest.orgId, '/members/auto-archive/upcoming?limit=25');
    } finally {
      await database.onModuleDestroy();
    }
    await sleep(50);
    const slice = readFileSync(logPath, 'utf8').slice(before);
    const entries = slice
      .split(/\n(?=\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(?:\.\d+)?[^\n]*\[\d+\][^\n]*LOG:)/)
      .filter((entry) => entry.includes('plan:') && entry.includes('duration:'));
    const normalized = entries.map((entry) => ({ entry, text: entry.replace(/\s+/g, ' ').toLowerCase() }));
    const pick = (predicate: (text: string) => boolean) => normalized.find((candidate) => predicate(candidate.text))?.entry;
    const has = (text: string, ...needles: string[]) => needles.every((needle) => text.includes(needle));
    const matched: Record<string, string | undefined> = {
      due_selection: pick((text) => has(text, 'lockrows', 'member_auto_archive_work')),
      cursor_scan: pick((text) => has(text, 'windowagg', 'customers')),
      upcoming: pick((text) => text.includes('query text: with noticed as (')),
    };
    const plans: Record<string, PlanReport & { raw: string }> = {};
    for (const [name, raw] of Object.entries(matched)) {
      if (!raw) continue;
      plans[name] = {
        method: 'auto_explain',
        plan: raw.trim().slice(0, 60_000),
        raw,
        seq_scans: seqScansIn(raw),
      };
    }
    const expectedPlans = ['due_selection', 'cursor_scan', 'upcoming'];
    return { status: expectedPlans.every((name) => plans[name] !== undefined)
      ? 'loaded' as const : 'loadable_incomplete' as const, plans };
  } catch {
    return { status: 'error' as const, plans: {} as Record<string, PlanReport & { raw: string }> };
  } finally {
    for (const role of roles) {
      await admin.unsafe(`ALTER ROLE ${role} RESET session_preload_libraries`);
      for (const [setting] of settings) {
        await admin.unsafe(`ALTER ROLE ${role} RESET ${setting}`);
      }
    }
  }
}

it('measures the automatic member archive on a disposable PostgreSQL cluster', async () => {
  const harness = await startCustomerPostgres({
    isolation: 'cluster',
    observer: true,
    runtimeConnections: 1,
    trackPlanning: true,
  });
  const admin = harness.admin;
  const observer = harness.observer;
  if (!observer) throw new Error('Missing isolated observer connection');
  const reports: Record<string, unknown>[] = [];
  try {
    await harness.admin`ALTER ROLE gymtrack_archive LOGIN`;
    const preload = await admin<{ setting: string }[]>`
      SELECT setting FROM pg_settings WHERE name = 'shared_preload_libraries'`;
    let statistics = preload[0]?.setting.split(',').some((item) => item.trim() === 'pg_stat_statements') ?? false;
    if (statistics) {
      try {
        await admin`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`;
        await snapshotCounters(admin, true);
      } catch {
        statistics = false;
      }
    }
    await waitForSafeLocalTime(admin);
    await seedDataset(admin, members);
    const largest = {
      orgId: gymId('gym', largestGymIndex),
      ownerId: gymId('owner', largestGymIndex),
    };
    const [largestRow] = await admin<{ members: number }[]>`
      SELECT count(*)::int AS members FROM app.customers WHERE organization_id = ${largest.orgId}`;
    const largestMembers = largestRow?.members ?? 0;
    expect(largestMembers).toBeGreaterThanOrEqual(Math.ceil(members * 0.2));

    const sparseArchive = createArchiveClient(harness);
    try {
      await resetArchiveState(admin);
      await seedAllTrackedFuture(admin);
      const tracked = await countCustomers(admin);
      const rawDue = Math.max(1, Math.round(members * 0.001));
      const due = rawDue % batchSize === 0 ? rawDue + 1 : rawDue;
      await seedArchiveDue(admin, 0, due, {
        noticeDaysAgo: 11,
        dueOffsetMs: -(2 * 60 * 60 * 1000),
      });
      await seedLease(admin);
      await admin`ANALYZE private.member_auto_archive_work`;
      reports.push(await measureScenario(
        'sparse_night',
        'realistic normal run with all members tracked, about 0.1% due and the 200 ms production pause',
        admin,
        observer,
        statistics,
        async (context) => {
          const worker = await runRealisticWorker(sparseArchive, randomUUID(), context.touchRss);
          expect(worker.outcome).toBe('drained');
          return {
            records: worker.records,
            extra: {
              due_members: due,
              tracked_members: tracked,
              realistic_pause_ms: realisticPauseMs,
            },
          };
        },
        async () => {
          const integrity = await archiveIntegrity(admin, due);
          expect(await countDueWork(admin)).toBe(0);
          return { archive_events: integrity };
        },
      ));
    } finally {
      await sparseArchive.client.end({ timeout: 5 });
    }

    const firstRunArchive = createArchiveClient(harness);
    try {
      await resetArchiveState(admin);
      await admin`ANALYZE private.member_auto_archive_work`;
      const totalCustomers = await countCustomers(admin);
      const boundedBatches = Math.min(20, Math.max(1, Math.ceil(totalCustomers / batchSize)));
      reports.push(await measureScenario(
        'first_run',
        'empty queue cursor discovery over all members, bounded to a fixed number of batches and extrapolated',
        admin,
        observer,
        statistics,
        async (context) => {
          const records = await runArchiveLoop(firstRunArchive, randomUUID(), {
            maxBatches: boundedBatches,
            pauseMs: realisticPauseMs,
            onBatch: context.touchRss,
          });
          expect(records.length).toBeGreaterThan(0);
          return { records };
        },
        async (outcome) => {
          const records = outcome.records;
          const measuredMembers = records.reduce(
            (sum, record) => sum + (record.summary?.claimed ?? 0) - (record.summary?.deferred ?? 0),
            0,
          );
          const meanBatchMs = records.reduce((sum, record) => sum + record.durationMs, 0) / records.length;
          const estimatedTotalBatches = Math.ceil(totalCustomers / batchSize);
          const pauses = Math.max(0, estimatedTotalBatches - 1);
          const estimatedTotalSeconds = (estimatedTotalBatches * meanBatchMs + pauses * realisticPauseMs) / 1000;
          const arithmetic = `ceil(${totalCustomers} members / ${batchSize}) = ${estimatedTotalBatches} batches; measured ${records.length} batches at mean ${roundMs(meanBatchMs)} ms/batch; estimated total = ${estimatedTotalBatches} * ${roundMs(meanBatchMs)} ms + ${pauses} * ${realisticPauseMs} ms pause = ${round2(estimatedTotalSeconds)} s`;
          await archiveIntegrity(admin, 0);
          return {
            first_run_extrapolation: {
              total_customers: totalCustomers,
              bounded_batches: boundedBatches,
              measured_batches: records.length,
              measured_members: measuredMembers,
              mean_batch_ms: roundMs(meanBatchMs),
              estimated_total_batches: estimatedTotalBatches,
              estimated_total_seconds: round2(estimatedTotalSeconds),
              arithmetic,
            },
          };
        },
      ));
    } finally {
      await firstRunArchive.client.end({ timeout: 5 });
    }

    const backlogArchive = createArchiveClient(harness);
    try {
      await resetArchiveState(admin);
      const lapsed = await countLapsed(admin);
      const backlogCount = Math.min(lapsed, 2003);
      expect(backlogCount).toBeGreaterThanOrEqual(2000);
      await seedArchiveDue(admin, 0, backlogCount, {
        noticeDaysAgo: 11,
        dueOffsetMs: -(2 * 60 * 60 * 1000),
      });
      await seedLease(admin);
      await admin`ANALYZE private.member_auto_archive_work`;
      reports.push(await measureScenario(
        'large_backlog',
        'at least 2000 archivable members drained with the production 200 ms pause',
        admin,
        observer,
        statistics,
        async (context) => {
          const records = await runArchiveLoop(backlogArchive, randomUUID(), {
            maxBatches: Math.ceil(backlogCount / batchSize) + 2,
            pauseMs: realisticPauseMs,
            onBatch: context.touchRss,
          });
          expect(records.at(-1)?.result).toBe('drained');
          return { records };
        },
        async (outcome) => {
          const archived = outcome.records.reduce((sum, record) => sum + (record.summary?.archived ?? 0), 0);
          expect(archived).toBe(backlogCount);
          const integrity = await archiveIntegrity(admin, backlogCount);
          expect(await countDueWork(admin)).toBe(0);
          return {
            archivable_members: backlogCount,
            lapsed_members: lapsed,
            archive_events: integrity,
          };
        },
      ));
    } finally {
      await backlogArchive.client.end({ timeout: 5 });
    }

    const catchUpArchive = createArchiveClient(harness);
    try {
      await resetArchiveState(admin);
      const lapsed = await countLapsed(admin);
      const perDay = Math.min(60, Math.max(1, Math.floor(lapsed / 18)));
      const archiveTotal = 3 * perDay;
      const noticeTotal = 3 * perDay;
      let offset = 0;
      for (const days of [3, 2, 1]) {
        await seedArchiveDue(admin, offset, perDay, {
          noticeDaysAgo: 11,
          dueOffsetMs: -(days * 24 * 60 * 60 * 1000),
        });
        offset += perDay;
      }
      for (const days of [3, 2, 1]) {
        await seedNoticeDue(admin, offset, perDay, {
          dueOffsetMs: -(days * 24 * 60 * 60 * 1000),
        });
        offset += perDay;
      }
      await seedLease(admin);
      await admin`ANALYZE private.member_auto_archive_work`;
      reports.push(await measureScenario(
        'three_day_catch_up',
        'three days of overdue notices and archives drained together with the production 200 ms pause',
        admin,
        observer,
        statistics,
        async (context) => {
          const records = await runArchiveLoop(catchUpArchive, randomUUID(), {
            maxBatches: Math.ceil((archiveTotal + noticeTotal) / batchSize) + 3,
            pauseMs: realisticPauseMs,
            onBatch: context.touchRss,
          });
          expect(records.at(-1)?.result).toBe('drained');
          return { records };
        },
        async (outcome) => {
          const archived = outcome.records.reduce((sum, record) => sum + (record.summary?.archived ?? 0), 0);
          const noticed = outcome.records.reduce((sum, record) => sum + (record.summary?.noticed ?? 0), 0);
          expect(archived).toBe(archiveTotal);
          expect(noticed).toBe(noticeTotal);
          const integrity = await archiveIntegrity(admin, archiveTotal);
          expect(await countDueWork(admin)).toBe(0);
          return {
            per_day_archives: perDay,
            per_day_notices: perDay,
            due_days: 3,
            archive_events: integrity,
          };
        },
      ));
    } finally {
      await catchUpArchive.client.end({ timeout: 5 });
    }

    const duplicateFirst = createArchiveClient(harness);
    const duplicateSecond = createArchiveClient(harness);
    try {
      await resetArchiveState(admin);
      const lapsed = await countLapsed(admin);
      const duplicateCount = Math.min(10, Math.max(1, lapsed));
      await seedArchiveDue(admin, 0, duplicateCount, {
        noticeDaysAgo: 11,
        dueOffsetMs: -(2 * 60 * 60 * 1000),
      });
      await seedLease(admin);
      await admin`ANALYZE private.member_auto_archive_work`;
      reports.push(await measureScenario(
        'duplicate_trigger',
        'two workers start at once; the second gets busy and no member is archived twice',
        admin,
        observer,
        statistics,
        async (context) => {
          let releaseFirst!: () => void;
          const release = new Promise<void>((resolve) => { releaseFirst = resolve; });
          let signalFirstInside!: () => void;
          const firstInside = new Promise<void>((resolve) => { signalFirstInside = resolve; });
          const firstPromise = executeArchiveBatch(
            duplicateFirst,
            randomUUID(),
            batchSize,
            archiveDecisions,
            async () => {
              signalFirstInside();
              await release;
            },
          );
          await firstInside;
          let secondRecord: BatchRecord;
          try {
            secondRecord = await executeArchiveBatch(duplicateSecond, randomUUID(), batchSize, archiveDecisions);
          } finally {
            releaseFirst();
          }
          const firstRecord = await firstPromise;
          context.touchRss();
          expect(secondRecord.result).toBe('busy');
          expect(secondRecord.counts.business).toBe(0);
          expect(firstRecord.result).not.toBe('busy');
          expect(firstRecord.summary?.archived).toBe(duplicateCount);
          return { records: [firstRecord, secondRecord] };
        },
        async (outcome) => {
          const [firstRecord, secondRecord] = outcome.records;
          if (!firstRecord || !secondRecord) throw new Error('Missing duplicate trigger records');
          const integrity = await archiveIntegrity(admin, duplicateCount);
          expect(await countDueWork(admin)).toBe(0);
          return {
            duplicate_trigger: {
              first_outcome: firstRecord.result,
              second_outcome: secondRecord.result,
              second_business_statements: secondRecord.counts.business,
              archived: firstRecord.summary?.archived ?? 0,
              distinct_members: integrity?.distinct_members ?? -1,
            },
          };
        },
      ));
    } finally {
      await duplicateFirst.client.end({ timeout: 5 });
      await duplicateSecond.client.end({ timeout: 5 });
    }

    const concurrentArchive = createArchiveClient(harness);
    try {
      await resetArchiveState(admin);
      const largestLapsed = await countLapsed(admin, largest.orgId);
      const upcomingCount = Math.min(60, Math.max(1, Math.floor(largestMembers * 0.05)), largestLapsed);
      await seedUpcoming(admin, 0, upcomingCount, { organizationId: largest.orgId, noticedDaysAgo: 2 });
      const lapsed = await countLapsed(admin);
      const concurrentBacklog = Math.min(5003, Math.max(0, lapsed - upcomingCount));
      await seedArchiveDue(admin, 0, concurrentBacklog, {
        noticeDaysAgo: 11,
        dueOffsetMs: -(2 * 60 * 60 * 1000),
        skipExisting: true,
      });
      await seedLease(admin);
      const [scratchRow] = await admin<{ id: string }[]>`
        SELECT c.id
        FROM app.customers c
        JOIN app.memberships m ON m.organization_id = c.organization_id AND m.customer_id = c.id
        WHERE c.organization_id = ${largest.orgId} AND m.status = 'active'
        ORDER BY c.member_number
        LIMIT 1`;
      let scratchId = scratchRow?.id;
      if (!scratchId) {
        const [fallbackRow] = await admin<{ id: string }[]>`
          SELECT c.id
          FROM app.customers c
          WHERE c.organization_id = ${largest.orgId}
            AND NOT EXISTS (
              SELECT 1 FROM private.member_auto_archive_work w
              WHERE w.organization_id = c.organization_id
                AND w.customer_id = c.id
                AND w.next_action_at <= now()
            )
          ORDER BY c.member_number
          LIMIT 1`;
        scratchId = fallbackRow?.id;
      }
      if (!scratchId) throw new Error('Missing foreground member');
      await admin`ANALYZE private.member_auto_archive_work`;
      const databases: DatabaseService[] = [
        runtimeDatabase(harness),
        runtimeDatabase(harness),
        runtimeDatabase(harness),
      ];
      const config = new ConfigService({ AUTO_ARCHIVE_ENABLED: 'true' });
      const owner: AuthenticatedUser = { id: largest.ownerId };
      try {
        const lanes = databases.map((database) => ({
          members: new MembersReadService(
            database,
            RbacRolloutState.disabled(),
            new CredentialGateService(database),
            config,
          ),
          archive: new MemberAutoArchiveService(database, config),
          writes: new MembersWriteService(database, RbacRolloutState.disabled(), config),
        }));
        let writeSequence = 0;
        const runForeground = async (count: number, record: boolean, touchRss: () => void) => {
          const samples = { members_list: [] as number[], upcoming_list: [] as number[], customer_write: [] as number[] };
          const push = (lane: keyof typeof samples, elapsed: number) => {
            if (record) samples[lane].push(elapsed);
          };
          await Promise.all([
            (async () => {
              for (let index = 0; index < count; index += 1) {
                const started = performance.now();
                const page = await lanes[0]!.members.listForRequest(owner, () => ({
                  organizationId: largest.orgId,
                  query: { limit: 25, offset: 0 },
                }));
                push('members_list', performance.now() - started);
                touchRss();
                if (page.autoArchive !== true) throw new Error('Members list lacked autoArchive');
              }
            })(),
            (async () => {
              for (let index = 0; index < count; index += 1) {
                const started = performance.now();
                const page = await lanes[1]!.archive.upcoming(owner, largest.orgId, '/members/auto-archive/upcoming?limit=25');
                push('upcoming_list', performance.now() - started);
                touchRss();
                if (page.total < upcomingCount) throw new Error('Upcoming list lost members');
              }
            })(),
            (async () => {
              for (let index = 0; index < count; index += 1) {
                const started = performance.now();
                writeSequence += 1;
                await lanes[2]!.writes.patch(owner, largest.orgId, scratchId, {
                  fullName: `Archive Perf Write ${writeSequence}`,
                });
                push('customer_write', performance.now() - started);
                touchRss();
              }
            })(),
          ]);
          if (record) {
            for (const lane of ['members_list', 'upcoming_list', 'customer_write'] as const) {
              expect(samples[lane], `foreground ${lane} samples`).toHaveLength(count);
            }
          }
          return samples;
        };
        const summarise = (samples: { members_list: number[]; upcoming_list: number[]; customer_write: number[] }) => ({
          members_list: timingSummary(samples.members_list),
          upcoming_list: timingSummary(samples.upcoming_list),
          customer_write: timingSummary(samples.customer_write),
          combined: timingSummary([
            ...samples.members_list,
            ...samples.upcoming_list,
            ...samples.customer_write,
          ]),
        });
        const iterations = Math.min(warmRuns, 25);
        const foregroundWarmup = Math.min(warmupRuns, 3);
        const baselineTouch = () => undefined;
        await runForeground(foregroundWarmup, false, baselineTouch);
        const baselineSamples = await runForeground(iterations, true, baselineTouch);
        const baseline = summarise(baselineSamples);
        reports.push(await measureScenario(
          'concurrent_traffic',
          'archive batches alongside three connections: owner members list, owner upcoming list and a customer write holding the gym advisory lock',
          admin,
          observer,
          statistics,
          async (context) => {
            let foregroundDone = false;
            const archiveRecords: BatchRecord[] = [];
            const archiveOwner = randomUUID();
            const foregroundPromise = runForeground(iterations, true, context.touchRss).then(
              (samples) => {
                foregroundDone = true;
                return samples;
              },
              (error) => {
                foregroundDone = true;
                throw error;
              },
            );
            const archivePromise = (async () => {
              while (!foregroundDone) {
                const record = await executeArchiveBatch(concurrentArchive, archiveOwner, batchSize, archiveDecisions);
                archiveRecords.push(record);
                context.touchRss();
                if (record.result === 'drained') break;
              }
            })();
            const outcomes = await Promise.allSettled([foregroundPromise, archivePromise]);
            const foregroundResult = outcomes[0];
            const archiveResult = outcomes[1];
            if (foregroundResult.status === 'rejected') throw foregroundResult.reason;
            if (archiveResult.status === 'rejected') throw archiveResult.reason;
            const withJob = summarise(foregroundResult.value);
            expect(archiveRecords.length).toBeGreaterThan(0);
            return {
              records: archiveRecords,
              extra: {
                foreground: {
                  iterations_per_lane: iterations,
                  warmup_per_lane: foregroundWarmup,
                  baseline,
                  with_job: withJob,
                },
                concurrent_backlog_seeded: concurrentBacklog,
              },
            };
          },
          async (outcome) => {
            const archived = outcome.records.reduce((sum, record) => sum + (record.summary?.archived ?? 0), 0);
            const integrity = await archiveIntegrity(admin, archived);
            return { archive_events: integrity };
          },
        ));
      } finally {
        await Promise.all(databases.map((database) => database.onModuleDestroy()));
      }
    } finally {
      await concurrentArchive.client.end({ timeout: 5 });
    }

    const ownerDatabase = runtimeDatabase(harness);
    try {
      await resetArchiveState(admin);
      const largestLapsed = await countLapsed(admin, largest.orgId);
      const upcomingCount = Math.min(
        200,
        Math.max(1, Math.floor(largestMembers * 0.2)),
        largestLapsed,
      );
      await seedUpcoming(admin, 0, upcomingCount, { organizationId: largest.orgId, noticedDaysAgo: 2 });
      await seedLease(admin);
      await admin`ANALYZE private.member_auto_archive_work`;
      const config = new ConfigService({ AUTO_ARCHIVE_ENABLED: 'true' });
      const service = new MemberAutoArchiveService(ownerDatabase, config);
      const owner: AuthenticatedUser = { id: largest.ownerId };
      let keptCount = 0;
      reports.push(await measureScenario(
        'owner_upcoming_garder',
        'owner upcoming list and Garder on the largest gym',
        admin,
        observer,
        statistics,
        async (context) => {
          const first = await service.upcoming(owner, largest.orgId, '/members/auto-archive/upcoming?limit=25');
          expect(first.total).toBe(upcomingCount);
          const keepCount = Math.min(10, upcomingCount);
          const ids: string[] = [];
          let after: string | undefined;
          while (ids.length < keepCount) {
            const url = `/members/auto-archive/upcoming?limit=50${after ? `&after=${encodeURIComponent(after)}` : ''}`;
            const page = await service.upcoming(owner, largest.orgId, url);
            ids.push(...page.items.map((item) => item.memberId));
            if (!page.nextCursor || page.items.length === 0) break;
            after = page.nextCursor;
          }
          expect(ids.length).toBeGreaterThanOrEqual(keepCount);
          const listWarmup = Math.min(warmupRuns, 3);
          const listRuns = Math.min(warmRuns, 25);
          for (let index = 0; index < listWarmup; index += 1) {
            await service.upcoming(owner, largest.orgId, '/members/auto-archive/upcoming?limit=25');
            context.touchRss();
          }
          const listTimes: number[] = [];
          for (let index = 0; index < listRuns; index += 1) {
            const started = performance.now();
            const page = await service.upcoming(owner, largest.orgId, '/members/auto-archive/upcoming?limit=25');
            listTimes.push(performance.now() - started);
            context.touchRss();
            expect(page.total).toBe(upcomingCount);
          }
          const listElapsedMs = listTimes.reduce((sum, value) => sum + value, 0);
          const day = siteDate(new Date(), 'Africa/Casablanca');
          const keptUntil = calendarAnniversary(day, 6);
          const keepTimes: number[] = [];
          let kept = 0;
          for (const memberId of ids.slice(0, keepCount)) {
            const started = performance.now();
            const response = await service.keep(owner, largest.orgId, memberId, {});
            keepTimes.push(performance.now() - started);
            context.touchRss();
            expect(response).toEqual({ memberId, keptUntil });
            kept += 1;
          }
          const keepElapsedMs = keepTimes.reduce((sum, value) => sum + value, 0);
          const afterKeep = await service.upcoming(owner, largest.orgId, '/members/auto-archive/upcoming?limit=25');
          expect(afterKeep.total).toBe(upcomingCount - kept);
          keptCount = kept;
          return {
            records: [],
            extra: {
              owner_upcoming: {
                total: first.total,
                page_items: first.items.length,
                next_cursor_present: first.nextCursor !== null,
                warmup_runs: listWarmup,
                latency_ms: timingSummary(listTimes),
                operations_per_s: listElapsedMs > 0 ? round2(listRuns / (listElapsedMs / 1000)) : 'unavailable',
              },
              garder: {
                kept,
                kept_until: keptUntil,
                latency_ms: timingSummary(keepTimes),
                operations_per_s: keepElapsedMs > 0 ? round2(kept / (keepElapsedMs / 1000)) : 'unavailable',
              },
            },
          };
        },
        async () => {
          const [audit] = await admin<{ count: number }[]>`
            SELECT count(*)::int AS count FROM private.audit_events
            WHERE organization_id = ${largest.orgId} AND event_type = 'member.auto_archive_kept'`;
          expect(audit?.count).toBe(keptCount);
          const integrity = await archiveIntegrity(admin, 0);
          return {
            kept_audit_events: audit?.count ?? 0,
            archive_events: integrity,
          };
        },
      ));
    } finally {
      await ownerDatabase.onModuleDestroy();
    }

    const scaleDatabase = runtimeDatabase(harness);
    try {
      const service = new MemberAutoArchiveService(scaleDatabase, new ConfigService({ AUTO_ARCHIVE_ENABLED: 'true' }));
      const largestLapsed = await countLapsed(admin, largest.orgId);
      const sizes = [...new Set([200, 1500, largestLapsed].map((size) => Math.min(size, largestLapsed)))];
      const scale: Record<string, unknown>[] = [];
      for (const size of sizes) {
        await resetArchiveState(admin);
        await seedUpcoming(admin, 0, size, { organizationId: largest.orgId, noticedDaysAgo: 2 });
        await seedLease(admin);
        await admin`ANALYZE private.member_auto_archive_work`;
        const times: number[] = [];
        for (let index = 0; index < warmRuns; index += 1) {
          const started = performance.now();
          const page = await service.upcoming({ id: largest.ownerId }, largest.orgId, '/members/auto-archive/upcoming?limit=25');
          times.push(performance.now() - started);
          expect(page.total).toBe(size);
        }
        scale.push({ noticed_members: size, latency_ms: timingSummary(times) });
        expect(Math.max(...times), `upcoming list with ${size} noticed members`).toBeLessThan(rollbackThresholds.p95Ms);
      }
      process.stdout.write(`ARCHIVE_PERF_UPCOMING ${JSON.stringify(scale)}\n`);
    } finally {
      await scaleDatabase.onModuleDestroy();
    }

    await resetArchiveState(admin);
    await seedLease(admin);
    const planDueCount = 5;
    await seedArchiveDue(admin, 0, planDueCount, {
      noticeDaysAgo: 11,
      dueOffsetMs: -(2 * 60 * 60 * 1000),
    });
    const largestLapsed = await countLapsed(admin, largest.orgId);
    const upcomingPlanCount = Math.max(0, Math.min(1500, largestLapsed - planDueCount));
    if (upcomingPlanCount > 0) {
      await seedUpcoming(admin, 0, upcomingPlanCount, {
        organizationId: largest.orgId,
        noticedDaysAgo: 2,
        skipExisting: true,
      });
    }
    await admin`ANALYZE private.member_auto_archive_work`;
    const manualPlans = await captureManualPlans(admin, largest.orgId);
    await admin`
      UPDATE private.member_auto_archive_lease
      SET scan_after = 0
      WHERE singleton`;
    const autoExplain = await captureAutoExplain(admin, harness, largest);
    const plans: Record<string, PlanReport> = {};
    const blockingPlans = ['due_selection', 'cursor_scan', 'coverage', 'returned', 'paid', 'claim_enrichment'];
    for (const name of ['due_selection', 'cursor_scan', 'coverage', 'returned', 'paid', 'claim_enrichment', 'upcoming']) {
      const autoPlan = autoExplain.plans[name];
      const selected = autoPlan ?? manualPlans[name];
      if (!selected) throw new Error(`Missing plan for ${name}`);
      plans[name] = { method: selected.method, plan: selected.plan, seq_scans: selected.seq_scans };
      if (blockingPlans.includes(name)) {
        expect(selected.seq_scans, `${name} sequential scan on a full-size business table`).toEqual([]);
      }
    }
    process.stdout.write(`ARCHIVE_PERF_PLANS ${JSON.stringify({
      auto_explain_status: autoExplain.status,
      host: hostAtStart,
      dataset: { members, gyms: gymCount, largest_gym_members: largestMembers },
      plans,
    })}\n`);
    process.stdout.write(`${markdownTable(reports)}\n`);
  } finally {
    await harness.close();
  }
});
