import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';

import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { resolveScope } from '../../src/customer-domain/scope/customer-scope.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from '../support/customer-postgres-harness.js';
import { runProvenance } from './perf-provenance.js';
import { hasDashboardCashProjection, rebuildDashboardCashProjection } from './perf-seed.js';
import { roundMs } from './perf-stats.js';
import { perfAnchor } from './perf-support.js';

const { atlas, atlasOwner, atlasOne } = customerFixture;
const concurrencyLevels = [1, 2, 4, 8] as const;
const operationsPerLevel = 24;
const warmupOperations = 8;
const totalOperations = warmupOperations + concurrencyLevels.length * operationsPerLevel;
const periodIds = Array.from({ length: totalOperations }, (_, index) => id(7_100 + index));

function stats(values: readonly number[]) {
  const sorted = [...values].sort((left, right) => left - right);
  const pct = (quantile: number) => {
    if (sorted.length === 0) return null;
    const index = Math.max(0, Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1));
    return roundMs(sorted[index] ?? 0);
  };
  return {
    n: sorted.length,
    p50: pct(0.5),
    p95: pct(0.95),
    max: sorted.length > 0 ? roundMs(sorted.at(-1) ?? 0) : null,
  };
}

function errorCode(error: unknown): string | null {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const code = (current as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    current = (current as { cause?: unknown }).cause;
  }
  return null;
}

async function seedWriteFixture(admin: CustomerPostgresHarness['admin']) {
  const membershipId = id(7_000);
  await admin.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id,
        start_date, end_date, status, price_minor, interval_months, currency, calendar_rule_id)
      VALUES (${membershipId}, ${atlas}, ${atlasOne}, ${id(50)}, ${id(60)},
        '2020-01-01', '2035-01-01', 'active', 25000, 1, 'MAD', 'calendar_anniversary_v1')`;
    await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      SELECT period.id, ${atlas}, ${atlasOne}, ${id(50)}, ${membershipId},
        (date '2020-01-01' + make_interval(months => period.ordinality::int))::date,
        (date '2020-01-01' + make_interval(months => period.ordinality::int + 1))::date,
        (date '2020-01-01' + make_interval(months => period.ordinality::int))::date,
        25000, 'expected'
      FROM unnest(${tx.array([...periodIds])}::uuid[]) WITH ORDINALITY AS period(id, ordinality)`;
  });
  await rebuildDashboardCashProjection(admin);
}

async function deadlockCount(admin: CustomerPostgresHarness['admin']): Promise<number> {
  const [row] = await admin<{ deadlocks: string }[]>`
    SELECT coalesce(sum(deadlocks), 0)::text AS deadlocks
    FROM pg_stat_database WHERE datname = current_database()`;
  return Number(row?.deadlocks ?? 0);
}

type PlanNode = {
  "Node Type"?: unknown;
  "Relation Name"?: unknown;
  "Index Name"?: unknown;
  "Plan Rows"?: unknown;
  "Actual Rows"?: unknown;
  "Actual Loops"?: unknown;
  "Shared Hit Blocks"?: unknown;
  "Shared Read Blocks"?: unknown;
  "Actual Total Time"?: unknown;
  Plans?: unknown;
  [key: string]: unknown;
};

type PlanDocument = {
  Plan?: PlanNode;
  "Planning Time"?: unknown;
  "Execution Time"?: unknown;
  Settings?: unknown;
};

const projectedRelations = ['dashboard_cash_collectors', 'dashboard_cash_daily'] as const;
const sourceRelations = ['payments', 'payment_reversals'] as const;
const monitoredRelations = [...projectedRelations, ...sourceRelations] as const;

type PlanScanFact = {
  relations: string[];
  node_type: string | null;
  relation_name: string | null;
  index_name: string | null;
  plan_rows: number | null;
  actual_rows: number | null;
  actual_loops: number | null;
  shared_hit_blocks: number | null;
  shared_read_blocks: number | null;
  actual_total_time_ms: number | null;
};

type RestrictedPlanSummary = {
  planning_ms: number | null;
  execution_ms: number | null;
  shared_hit_blocks: number | null;
  shared_read_blocks: number | null;
  relation_loops: Record<string, number>;
  matching_nodes: PlanScanFact[];
};

function planNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function planString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function parsePlanDocument(explain: unknown[]): PlanDocument {
  const outer = explain[0];
  const rows = Array.isArray(outer) ? outer : [outer];
  const first = rows[0];
  if (!first || typeof first !== 'object') throw new Error('Missing restricted EXPLAIN row');
  const record = first as Record<string, unknown>;
  const raw = 'QUERY PLAN' in record ? record['QUERY PLAN'] : Object.values(record)[0];
  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('Missing restricted EXPLAIN plan');
  const document = parsed[0];
  if (!document || typeof document !== 'object') throw new Error('Invalid restricted EXPLAIN plan');
  return document as PlanDocument;
}

function planNode(value: unknown): PlanNode | null {
  return value && typeof value === 'object' ? value as PlanNode : null;
}

function walkPlanNode(node: PlanNode | null, visit: (node: PlanNode) => void) {
  if (!node) return;
  visit(node);
  if (!Array.isArray(node.Plans)) return;
  for (const child of node.Plans) walkPlanNode(planNode(child), visit);
}

function summarizeRestrictedPlan(explain: unknown[]): RestrictedPlanSummary {
  const document = parsePlanDocument(explain);
  const nodes: PlanScanFact[] = [];
  walkPlanNode(planNode(document.Plan), (node) => {
    const relationName = planString(node['Relation Name']);
    const indexName = planString(node['Index Name']);
    const relations = monitoredRelations.filter((relation) =>
      relationName === relation || (indexName !== null && indexName.startsWith(`${relation}_`)));
    if (relations.length === 0) return;
    nodes.push({
      relations: [...relations],
      node_type: planString(node['Node Type']),
      relation_name: relationName,
      index_name: indexName,
      plan_rows: planNumber(node['Plan Rows']),
      actual_rows: planNumber(node['Actual Rows']),
      actual_loops: planNumber(node['Actual Loops']),
      shared_hit_blocks: planNumber(node['Shared Hit Blocks']),
      shared_read_blocks: planNumber(node['Shared Read Blocks']),
      actual_total_time_ms: planNumber(node['Actual Total Time']),
    });
  });
  const relationLoops = Object.fromEntries(monitoredRelations.map((relation) => [
    relation,
    nodes.filter((node) => node.relations.includes(relation))
      .reduce((sum, node) => sum + (node.actual_loops ?? 0), 0),
  ])) as Record<string, number>;
  return {
    planning_ms: planNumber(document['Planning Time']),
    execution_ms: planNumber(document['Execution Time']),
    shared_hit_blocks: planNumber(document.Plan?.['Shared Hit Blocks']),
    shared_read_blocks: planNumber(document.Plan?.['Shared Read Blocks']),
    relation_loops: relationLoops,
    matching_nodes: nodes,
  };
}

async function captureProjectionExplain(harness: CustomerPostgresHarness) {
  if (!(await hasDashboardCashProjection(harness.admin))) return null;
  const gate = new CredentialGateService(harness.database);
  const service = new FinancialReadService(
    harness.database,
    new RbacRolloutState([
      'memberships.read', 'members.read', 'plans.read', 'periods.read',
      'payments.read', 'payments.summary.read', 'payments.collect',
    ]),
    gate,
  );
  const reader = (service as unknown as {
    readDashboardCashSummary?: (...args: unknown[]) => Promise<unknown>;
  }).readDashboardCashSummary;
  if (typeof reader !== 'function') return null;
  const dialect = new PgDialect();
  const plans: unknown[] = [];
  await gate.withAllowedIdentityRead({ id: atlasOwner }, async (tx) => {
    const scope = await resolveScope(tx, atlasOwner, atlas);
    const proxy = new Proxy(tx, {
      get(target, prop, receiver) {
        if (prop !== 'execute') return Reflect.get(target, prop, receiver);
        return async (query: Parameters<typeof tx.execute>[0]) => {
          const parsed = dialect.sqlToQuery(query as never);
          if (!parsed.sql.includes('dashboard_cash_site_state')) return tx.execute(query as never);
          plans.push(await tx.execute(
            sql`EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON) ${query as never}`,
          ));
          return tx.execute(query as never);
        };
      },
    });
    await reader.call(service, proxy, scope);
  });
  return plans.length > 0 ? plans : null;
}

describe('dashboard write cost', () => {
  it('measures payment and reversal write latency and the ready projection plan', async () => {
    const anchor = perfAnchor();
    const harness = await startCustomerPostgres({ isolation: 'cluster', runtimeConnections: 1 });
    const writeClient = postgres({
      host: '127.0.0.1',
      port: harness.port,
      database: harness.databaseName,
      user: 'postgres',
      max: 8,
      onnotice: () => {},
    });
    try {
      const projectionAvailable = await hasDashboardCashProjection(harness.admin);
      await seedWriteFixture(harness.admin);
      await Promise.all(Array.from({ length: 8 }, () => writeClient`SELECT 1`));

      const insertPayment = async (slot: number, paymentId: string) => {
        await writeClient`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor,
            received_at, recorded_at, recorded_by_auth_user_id, collected_site_id)
          VALUES (${paymentId}, ${atlas}, ${periodIds[slot]!}, 25000, ${anchor}, ${anchor},
            ${atlasOwner}, ${atlasOne})`;
      };
      const insertReversal = async (slot: number, paymentId: string) => {
        await writeClient`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
          VALUES (${atlas}, ${periodIds[slot]!}, ${paymentId})`;
        await writeClient`INSERT INTO app.payment_reversals(organization_id, payment_id,
            reversed_by_auth_user_id, reason, reversed_at)
          VALUES (${atlas}, ${paymentId}, ${atlasOwner}, 'write perf reversal', ${anchor})`;
      };

      let nextSlot = 0;
      for (let warmup = 0; warmup < warmupOperations; warmup += 1) {
        const slot = nextSlot;
        nextSlot += 1;
        const paymentId = id(7_300 + slot);
        await insertPayment(slot, paymentId);
        await insertReversal(slot, paymentId);
      }

      const measurements = [];
      for (const concurrency of concurrencyLevels) {
        const slots = Array.from({ length: operationsPerLevel }, () => {
          const slot = nextSlot;
          nextSlot += 1;
          return slot;
        });
        const paymentMs: number[] = [];
        const reversalMs: number[] = [];
        const errors: Array<{ phase: 'payment' | 'reversal'; slot: number; code: string | null }> = [];
        const before = await deadlockCount(harness.admin);
        let sampling = true;
        let lockWaitSamples = 0;
        const sampler = (async () => {
          while (sampling) {
            try {
              const [row] = await harness.admin<{ waiting: number }[]>`
                SELECT count(*)::int AS waiting
                FROM pg_stat_activity
                WHERE datname = current_database() AND usename = 'postgres'
                  AND wait_event_type = 'Lock'
                  AND query ~* 'ledger_page|payments|payment_reversals|period_settlements|dashboard_cash'`;
              lockWaitSamples += row?.waiting ?? 0;
            } catch {}
            await delay(1);
          }
        })();
        for (let offset = 0; offset < slots.length; offset += concurrency) {
          const batch = slots.slice(offset, offset + concurrency);
          await Promise.all(batch.map(async (slot) => {
            const paymentId = id(7_300 + slot);
            try {
              const started = performance.now();
              await insertPayment(slot, paymentId);
              paymentMs.push(performance.now() - started);
            } catch (error) {
              errors.push({ phase: 'payment', slot, code: errorCode(error) });
              return;
            }
            try {
              const started = performance.now();
              await insertReversal(slot, paymentId);
              reversalMs.push(performance.now() - started);
            } catch (error) {
              errors.push({ phase: 'reversal', slot, code: errorCode(error) });
            }
          }));
        }
        sampling = false;
        await sampler;
        const after = await deadlockCount(harness.admin);
        measurements.push({
          concurrency,
          operations: operationsPerLevel,
          samples: { payment: paymentMs.length, reversal: reversalMs.length },
          payment_ms: stats(paymentMs),
          reversal_ms: stats(reversalMs),
          errors: errors.length,
          error_details: errors.slice(0, 5),
          deadlocks: after - before,
          lock_wait_samples: lockWaitSamples,
        });
      }

      const explain = await captureProjectionExplain(harness);
      const restrictedPlan = explain ? summarizeRestrictedPlan(explain) : null;
      const report = {
        revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
        anchor: anchor.toISOString(),
        provenance: await runProvenance(harness.admin, {
          kind: 'dashboard-write',
          concurrency: [...concurrencyLevels],
          operations_per_level: operationsPerLevel,
          warmup_operations: warmupOperations,
        }),
        projection: {
          migration_available: projectionAvailable,
          explain_captured: explain !== null,
        },
        concurrency: measurements,
        explain,
        restricted_plan: restrictedPlan,
      };
      const output = process.env.GYMTRACK_PERF_OUTPUT;
      if (output) writeFileSync(`${output}.write.json`, `${JSON.stringify(report, null, 2)}\n`);

      expect(measurements).toHaveLength(concurrencyLevels.length);
      for (const measurement of measurements) {
        expect(measurement.samples.payment).toBeGreaterThan(0);
        expect(measurement.samples.reversal).toBeGreaterThan(0);
        expect(measurement.errors).toBe(0);
        expect(measurement.deadlocks).toBe(0);
      }
      if (projectionAvailable) {
        expect(explain).not.toBeNull();
        expect(restrictedPlan).not.toBeNull();
        expect(restrictedPlan?.relation_loops.dashboard_cash_collectors ?? 0).toBeGreaterThan(0);
        expect(restrictedPlan?.relation_loops.dashboard_cash_daily ?? 0).toBeGreaterThan(0);
        expect(restrictedPlan?.matching_nodes.filter((node) =>
          node.relations.includes('payments') || node.relations.includes('payment_reversals'))).toEqual([]);
      }
    } finally {
      await writeClient.end({ timeout: 5 });
      await harness.close();
    }
  });
});
