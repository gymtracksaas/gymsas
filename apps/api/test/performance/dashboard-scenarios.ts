import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { deepStrictEqual } from 'node:assert';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { DashboardOverviewService } from '../../src/dashboard-overview/dashboard-overview.service.js';
import type { DatabaseService, DatabaseTransaction } from '../../src/database/database.service.js';
import { MembershipDeadlinesService } from '../../src/membership-deadlines/membership-deadlines.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { runObservedDatabaseTransaction } from '../../src/telemetry/telemetry.database.js';
import { setActiveTelemetryRuntime, type TelemetryRuntime } from '../../src/telemetry/telemetry.runtime.js';
import { customerFixture, id, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { resolveScope, type CustomerScope } from '../../src/customer-domain/scope/customer-scope.js';
import { attemptCountFailures, cellCountFailures, lifecycleCountFailures, recoveryFailures } from './dashboard-checks.js';
import { compareSummary, detailIdentifiers, effectiveAccess, foreignIdentifiers, loadSummaryOracle } from './dashboard-oracle.js';
import {
  accountSections,
  classifyDatabaseCause,
  classifyFailure,
  evaluateRun,
  isAcceptable,
  resolvePairedFailure,
  sectionFailure,
  type Expectation,
  type FailureRecord,
  type SectionFailure,
  type SectionKey,
  type SectionRecovery,
  type Verdict,
} from './dashboard-outcome.js';
import type { WorkloadName } from './perf-config.js';
import { rebuildDashboardCashProjection, seedAuthorizationPayments } from './perf-seed.js';
import { deterministicId, roundMs, summary } from './perf-stats.js';

type Admin = CustomerPostgresHarness['admin'];
type Phase = 'admission' | 'acquire' | 'finish';
type Scale = { warmRuns: number; warmupRuns: number };
const authorizationPasses = 3;
const recoveryAttempts = 2;
const recoveryActors = ['owner', 'site_restricted_summary_role', 'summary_only_role', 'rif_owner'] as const;

export type Workload = WorkloadName;
export type DeadlineReadStrategy = 'sequential' | 'pipelined' | 'paired';
export type SectionName = 'upcoming' | 'expired' | 'deadlines' | 'summary';
export type PairedDeadlinesReader = MembershipDeadlinesService & {
  readDashboardPreviews?: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<unknown>;
};

type PendingPairFailure = {
  failure: SectionFailure;
  afterOperation: number;
};

type Probe = {
  operations: Record<string, number>;
  started: string[];
  phases: Record<Phase, number[]>;
  statements: number;
  transactions: number;
  reported: number;
  timeouts: number;
  rejections: number;
  poolInUse: number;
  poolWaiting: number;
  rawCause: FailureRecord | undefined;
  sectionFailures: SectionFailure[];
  recoveries: SectionRecovery[];
  pendingPairFailures: PendingPairFailure[];
};

type DeclaredAccess = {
  permissions: readonly string[];
  activeSites: readonly string[];
  revokedSites: readonly string[];
  revoked: boolean;
};

type Actor = {
  name: string;
  kind: 'performance' | 'authorization';
  access?: DeclaredAccess;
  summaryOnly?: boolean;
  ownerRole?: boolean;
  user: AuthenticatedUser;
  organization: string;
  expectation: Expectation;
  visibleSites: readonly string[] | null;
  forbiddenSites: readonly string[];
};

type Run = {
  wallMs: number;
  workspaceMs: number | undefined;
  startedMs: number | undefined;
  upcomingDeliveryMs?: number;
  expiredDeliveryMs?: number;
  sectionMs: number[];
  sections: object[];
  entryRoute?: string;
  failure: FailureRecord | undefined;
  verdict: Verdict;
  probe: Probe;
};

export type Observation = {
  actor: string;
  dataset: string;
  phase: 'cold' | 'warm' | 'concurrent' | 'recovery' | 'authorization';
  workload?: Workload;
  round?: number;
  concurrency?: number;
  verdict: Verdict;
  failure?: FailureRecord;
  failure_phase?: string;
  sections_emitted: number;
  sections_populated: number;
  sections_degraded: string[];
  section_failures: SectionFailure[];
  recoveries: SectionRecovery[];
  wall_ms: number;
  stream_start_ms: number | null;
  workspace_delivery_ms: number | null;
  identity_bind_ms: number | null;
  credential_gate_ms: number | null;
  dashboard_entry_ms: number | null;
  customer_workspace_ms: number | null;
  first_section_ms: number | null;
  upcoming_ms: number | null;
  expired_ms: number | null;
  deadlines_pair_ms: number | null;
  upcoming_delivery_ms: number | null;
  expired_delivery_ms: number | null;
  cash_ms: number | null;
  admission_ms: number | null;
  acquire_ms: number | null;
  transaction_ms: number | null;
  finish_ms: number | null;
  statements: number;
  transactions: number;
  admission_rejections: number;
  database_timeouts: number;
  unexpected_reports: number;
  pool_in_use_max: number;
  pool_waiting_max: number;
  digest: string;
};

const { atlas, rif, atlasOwner, atlasManager, dualUser, provisioningOwner, platformOnly, atlasOne, atlasTwo, rifOnly } = customerFixture;

const restrictedUser = deterministicId('perf-dashboard:restricted-user');
const rifOwner = deterministicId('perf-dashboard:rif-owner');
const summaryOnlyUser = deterministicId('perf-dashboard:summary-only-user');
const summaryUnassignedUser = deterministicId('perf-dashboard:summary-unassigned-user');
const summaryRevokedUser = deterministicId('perf-dashboard:summary-revoked-user');
const revokedMembershipUser = deterministicId('perf-dashboard:revoked-membership-user');
const noSummaryUser = deterministicId('perf-dashboard:no-summary-user');

const rollout = new RbacRolloutState([
  'payments.summary.read', 'memberships.read', 'members.read', 'plans.read', 'periods.read',
]);

const allSections = ['upcoming', 'expired', 'overdue', 'summary'] as const;

const summaryOnlyPermissions = ['payments.summary.read'] as const;
const deskPermissions = [...rollout.enabledActions].sort();

export const dashboardActors: readonly Actor[] = [
  {
    name: 'owner', kind: 'performance', ownerRole: true, user: { id: atlasOwner }, organization: atlas,
    expectation: { kind: 'permitted', sections: allSections }, visibleSites: null, forbiddenSites: [],
  },
  {
    name: 'site_restricted_summary_role', kind: 'performance', user: { id: restrictedUser }, organization: atlas,
    expectation: { kind: 'permitted', sections: allSections }, visibleSites: [atlasOne], forbiddenSites: [atlasTwo],
    access: { permissions: deskPermissions, activeSites: [atlasOne], revokedSites: [], revoked: false },
  },
  {
    name: 'summary_only_role', kind: 'performance', user: { id: summaryOnlyUser }, organization: atlas, summaryOnly: true,
    expectation: { kind: 'permitted', sections: ['summary'] }, visibleSites: [atlasOne], forbiddenSites: [atlasTwo],
    access: { permissions: summaryOnlyPermissions, activeSites: [atlasOne], revokedSites: [atlasTwo], revoked: false },
  },
  {
    name: 'manager_deadlines_only', kind: 'performance', user: { id: atlasManager }, organization: atlas,
    expectation: { kind: 'permitted', sections: ['upcoming', 'expired', 'overdue'] }, visibleSites: null, forbiddenSites: [],
  },
  {
    name: 'rif_owner', kind: 'performance', ownerRole: true, user: { id: rifOwner }, organization: rif,
    expectation: { kind: 'permitted', sections: allSections }, visibleSites: null, forbiddenSites: [],
  },
  {
    name: 'denied_foreign_organization', kind: 'performance', user: { id: atlasOwner }, organization: rif,
    expectation: { kind: 'denied' }, visibleSites: null, forbiddenSites: [rifOnly],
  },
  {
    name: 'summary_only_foreign_organization', kind: 'authorization', user: { id: summaryOnlyUser }, organization: rif, summaryOnly: true,
    expectation: { kind: 'denied' }, visibleSites: null, forbiddenSites: [rifOnly],
  },
  {
    name: 'summary_only_unassigned', kind: 'authorization', user: { id: summaryUnassignedUser }, organization: atlas, summaryOnly: true,
    expectation: { kind: 'permitted', sections: ['summary'] }, visibleSites: [], forbiddenSites: [atlasOne, atlasTwo],
    access: { permissions: summaryOnlyPermissions, activeSites: [], revokedSites: [], revoked: false },
  },
  {
    name: 'summary_only_revoked_assignment', kind: 'authorization', user: { id: summaryRevokedUser }, organization: atlas, summaryOnly: true,
    expectation: { kind: 'permitted', sections: ['summary'] }, visibleSites: [], forbiddenSites: [atlasOne, atlasTwo],
    access: { permissions: summaryOnlyPermissions, activeSites: [], revokedSites: [atlasOne], revoked: false },
  },
  {
    name: 'revoked_staff_membership', kind: 'authorization', user: { id: revokedMembershipUser }, organization: atlas, summaryOnly: true,
    expectation: { kind: 'denied' }, visibleSites: null, forbiddenSites: [atlasOne, atlasTwo],
    access: { permissions: summaryOnlyPermissions, activeSites: [atlasOne], revokedSites: [], revoked: true },
  },
  {
    name: 'no_summary_grant', kind: 'authorization', user: { id: noSummaryUser }, organization: atlas, summaryOnly: true,
    expectation: { kind: 'permitted', sections: [] }, visibleSites: [], forbiddenSites: [atlasOne, atlasTwo],
    access: { permissions: ['plans.read'], activeSites: [atlasOne], revokedSites: [], revoked: false },
  },
];

type EntryActor = {
  name: string;
  user: AuthenticatedUser;
  expectedRoute: 'start' | 'admin' | 'choose' | 'no-access';
};

export const dashboardEntryActors: readonly EntryActor[] = [
  { name: 'direct_login_chooser', user: { id: dualUser }, expectedRoute: 'choose' },
  { name: 'direct_login_provisioning', user: { id: provisioningOwner }, expectedRoute: 'start' },
  { name: 'direct_login_admin', user: { id: platformOnly }, expectedRoute: 'admin' },
];

const workloads: Record<Workload, readonly string[]> = {
  owner: ['owner'],
  restricted: ['site_restricted_summary_role'],
  summary_only: ['summary_only_role'],
  single_tenant: ['owner', 'site_restricted_summary_role', 'summary_only_role', 'manager_deadlines_only'],
  mixed_tenant: ['owner', 'site_restricted_summary_role', 'summary_only_role', 'rif_owner', 'manager_deadlines_only', 'denied_foreign_organization'],
};

const probes = new AsyncLocalStorage<Probe>();

function newProbe(): Probe {
  return {
    operations: {}, started: [], phases: { admission: [], acquire: [], finish: [] }, statements: 0, transactions: 0,
    reported: 0, timeouts: 0, rejections: 0, poolInUse: 0, poolWaiting: 0, rawCause: undefined,
    sectionFailures: [], recoveries: [], pendingPairFailures: [],
  };
}

const probeRuntime: TelemetryRuntime = {
  reportUnexpectedError: () => {
    const probe = probes.getStore();
    if (probe) probe.reported += 1;
  },
  markDatabaseTimeout: () => {
    const probe = probes.getStore();
    if (probe) probe.timeouts += 1;
  },
  recordRequestMetric: (name, value) => {
    const probe = probes.getStore();
    if (!probe) return;
    if (name === 'db_admission_rejections') probe.rejections += value;
    if (name === 'db_pool_in_use_max') probe.poolInUse = Math.max(probe.poolInUse, value);
    if (name === 'db_pool_waiting_max') probe.poolWaiting = Math.max(probe.poolWaiting, value);
  },
  traceDatabaseOperation: async (operation, work) => {
    const probe = probes.getStore();
    if (!probe) return work(() => undefined);
    probe.started.push(operation);
    if (operation === 'identity_read' || operation === 'identity_write') probe.transactions += 1;
    const started = performance.now();
    try {
      return await work((phase, elapsedMs) => {
        probe.phases[phase].push(elapsedMs);
      });
    } catch (error) {
      const failure = sectionFailure(operation, error, { rejected: probe.rejections > 0 });
      if (failure && operation === 'dashboard_deadlines_pair') {
        probe.pendingPairFailures.push({ failure, afterOperation: probe.started.length });
      } else if (failure) {
        probe.sectionFailures.push(failure);
      }
      throw error;
    } finally {
      probe.operations[operation] = (probe.operations[operation] ?? 0) + performance.now() - started;
    }
  },
  countDatabaseStatement: () => {
    const probe = probes.getStore();
    if (probe) probe.statements += 1;
  },
};

export async function seedDashboardActors(admin: Admin, anchor: Date, guardClock = true) {
  const role = deterministicId('perf-dashboard:role');
  const restrictedMembership = deterministicId('perf-dashboard:restricted-membership');
  const rifMembership = deterministicId('perf-dashboard:rif-membership');
  const anchorIso = anchor.toISOString();
  await admin.begin(async (sql) => {
    await sql`INSERT INTO auth.users VALUES (${restrictedUser}), (${rifOwner}), (${summaryOnlyUser}),
      (${summaryUnassignedUser}), (${summaryRevokedUser}), (${revokedMembershipUser}), (${noSummaryUser})`;
    const summaryRole = deterministicId('perf-dashboard:summary-role');
    const plansRole = deterministicId('perf-dashboard:plans-role');
    await sql`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES
      (${summaryRole}, ${atlas}, 'Perf summary only', 1), (${plansRole}, ${atlas}, 'Perf plans only', 1)`;
    await sql`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
      (${summaryRole}, 'payments.summary.read'), (${plansRole}, 'plans.read')`;
    const summaryOnlyMembership = deterministicId('perf-dashboard:summary-only-membership');
    const summaryUnassignedMembership = deterministicId('perf-dashboard:summary-unassigned-membership');
    const summaryRevokedMembership = deterministicId('perf-dashboard:summary-revoked-membership');
    const revokedMembership = deterministicId('perf-dashboard:revoked-membership');
    const noSummaryMembership = deterministicId('perf-dashboard:no-summary-membership');
    await sql`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, contact_email, revoked_at) VALUES
      (${summaryOnlyMembership}, ${atlas}, ${summaryOnlyUser}, NULL, ${summaryRole}, 'perf.summary@atlas.test', NULL),
      (${summaryUnassignedMembership}, ${atlas}, ${summaryUnassignedUser}, NULL, ${summaryRole}, 'perf.unassigned@atlas.test', NULL),
      (${summaryRevokedMembership}, ${atlas}, ${summaryRevokedUser}, NULL, ${summaryRole}, 'perf.revoked@atlas.test', NULL),
      (${revokedMembership}, ${atlas}, ${revokedMembershipUser}, NULL, ${summaryRole}, 'perf.gone@atlas.test', ${anchorIso}::timestamptz),
      (${noSummaryMembership}, ${atlas}, ${noSummaryUser}, NULL, ${plansRole}, 'perf.plans@atlas.test', NULL)`;
    await sql`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id, revoked_at) VALUES
      (${deterministicId('perf-dashboard:summary-assignment-one')}, ${atlas}, ${summaryOnlyMembership}, ${atlasOne}, NULL),
      (${deterministicId('perf-dashboard:summary-assignment-two')}, ${atlas}, ${summaryOnlyMembership}, ${atlasTwo}, ${anchorIso}::timestamptz),
      (${deterministicId('perf-dashboard:summary-assignment-revoked')}, ${atlas}, ${summaryRevokedMembership}, ${atlasOne}, ${anchorIso}::timestamptz),
      (${deterministicId('perf-dashboard:gone-assignment')}, ${atlas}, ${revokedMembership}, ${atlasOne}, NULL),
      (${deterministicId('perf-dashboard:plans-assignment')}, ${atlas}, ${noSummaryMembership}, ${atlasOne}, NULL)`;
    await sql`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
      VALUES (${role}, ${atlas}, 'Perf dashboard desk', 1)`;
    await sql`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      SELECT ${role}, key FROM unnest(${[...rollout.enabledActions]}::text[]) AS key`;
    await sql`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, contact_email) VALUES
      (${restrictedMembership}, ${atlas}, ${restrictedUser}, NULL, ${role}, 'perf.desk@atlas.test'),
      (${rifMembership}, ${rif}, ${rifOwner}, 'owner', NULL, 'perf.owner@rif.test')`;
    await sql`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
      VALUES (${deterministicId('perf-dashboard:assignment')}, ${atlas}, ${restrictedMembership}, ${atlasOne})`;
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`CREATE TEMP TABLE perf_rif ON COMMIT DROP AS
      SELECT n, 'perf-dashboard:rif-period:' || n AS seed,
        ${anchorIso}::timestamptz - (ARRAY[interval '1 hour', interval '3 days', interval '40 days'])[n] AS received_at
      FROM generate_series(1, 3) n`;
    await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      SELECT md5(seed)::uuid, ${rif}, ${rifOnly}, ${id(52)}::uuid, ${id(72)}::uuid,
        (received_at AT TIME ZONE 'UTC')::date, (received_at AT TIME ZONE 'UTC')::date + 1,
        (received_at AT TIME ZONE 'UTC')::date, 25000, 'expected'
      FROM perf_rif`;
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_at, recorded_by_auth_user_id, collected_site_id)
      SELECT md5(seed || 'payment')::uuid, ${rif}, md5(seed)::uuid, 25000 * n, received_at, received_at,
        ${rifOwner}, ${rifOnly}
      FROM perf_rif`;
    await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
      SELECT ${rif}, md5(seed || 'payment')::uuid, ${rifOwner}, 'perf reversal', ${anchorIso}::timestamptz - interval '30 minutes'
      FROM perf_rif WHERE n = 3`;
  });
  await seedAuthorizationPayments(admin, anchor, guardClock);
  await rebuildDashboardCashProjection(admin);
}

function observedDatabase(database: DatabaseService): DatabaseService {
  return new Proxy(database, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (key !== 'withIdentity') return method.bind(target);
      return async (...args: unknown[]) => {
        try {
          return await method.apply(target, args);
        } catch (error) {
          const probe = probes.getStore();
          if (probe) probe.rawCause = classifyDatabaseCause(error, { rejected: probe.rejections > 0 });
          throw error;
        }
      };
    },
  });
}

type Factory<T> = (database: DatabaseService, rollout: RbacRolloutState, gate: CredentialGateService) => T;

export type ServiceFactories = {
  deadlines?: Factory<MembershipDeadlinesService>;
  financial?: Factory<FinancialReadService>;
};

export function parseDeadlineReads(raw: string | undefined): DeadlineReadStrategy | undefined {
  if (raw === undefined) return undefined;
  if (raw === 'sequential' || raw === 'pipelined' || raw === 'paired') return raw;
  throw new Error('GYMTRACK_PERF_DEADLINE_READS must be sequential, pipelined or paired');
}

export function deadlineReadsOf(dashboard: object): DeadlineReadStrategy {
  const value = 'deadlineReads' in dashboard ? dashboard.deadlineReads : undefined;
  if (value === undefined || value === 'sequential') return 'sequential';
  if (value === 'pipelined' || value === 'paired') return value;
  throw new Error('Dashboard deadline reads must be sequential, pipelined or paired');
}

function configureDeadlineReads(dashboard: DashboardOverviewService, raw: string | undefined): DeadlineReadStrategy {
  const strategy = parseDeadlineReads(raw);
  if (strategy === undefined || strategy === 'sequential') return deadlineReadsOf(dashboard);
  throw new Error(`Unsupported deadline read strategy: ${strategy}`);
}

function dashboardFor(database: DatabaseService, factories: ServiceFactories = {}) {
  const observed = observedDatabase(database);
  const gate = new CredentialGateService(observed);
  const financial = factories.financial?.(observed, rollout, gate) ?? new FinancialReadService(observed, rollout, gate);
  const deadlines = factories.deadlines?.(observed, rollout, gate) ?? new MembershipDeadlinesService(observed, rollout, gate);
  const dashboard = new DashboardOverviewService(gate, rollout, deadlines, financial);
  configureDeadlineReads(dashboard, process.env.GYMTRACK_PERF_DEADLINE_READS);
  return dashboard;
}

export async function inspectDashboard(admin: Admin, database: DatabaseService, actorName: string, factories?: ServiceFactories) {
  setActiveTelemetryRuntime(probeRuntime);
  try {
    const actor = actorNamed(actorName);
    const run = await runDashboard(dashboardFor(database, factories), actor);
    return {
      observation: observe(actor, run, { dataset: 'inspection', phase: 'authorization' }),
      sections: run.sections,
      verification: await verifyRun(admin, actor, run),
    };
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

function finalizeProbe(probe: Probe, expectation: Expectation, sections: readonly object[]) {
  const expectedSections = expectation.kind === 'permitted' ? expectation.sections : [];
  for (const pending of probe.pendingPairFailures) {
    const fallbackOperations = probe.started.slice(pending.afterOperation);
    const recovery = resolvePairedFailure(pending.failure, fallbackOperations, expectedSections, sections);
    if (recovery) probe.recoveries.push(recovery);
    else probe.sectionFailures.push(pending.failure);
  }
  probe.pendingPairFailures = [];
}

function runDashboard(dashboard: DashboardOverviewService, actor: Actor): Promise<Run> {
  const probe = newProbe();
  return probes.run(probe, async () => {
    const begun = performance.now();
    const sections: object[] = [];
    const sectionMs: number[] = [];
    let workspaceMs: number | undefined;
    let startedMs: number | undefined;
    let upcomingDeliveryMs: number | undefined;
    let expiredDeliveryMs: number | undefined;
    let failure: FailureRecord | undefined;
    try {
      await dashboard.read(actor.user, actor.organization, '/dashboard-overview', new AbortController().signal,
        () => {
          startedMs ??= performance.now() - begun;
        },
        (delivered) => {
          const elapsed = performance.now() - begun;
          if ('workspace' in delivered && actor.expectation.kind === 'permitted') {
            workspaceMs ??= elapsed;
            return Promise.resolve();
          }
          if ('upcoming' in delivered && delivered.upcoming !== null && delivered.upcoming !== undefined) upcomingDeliveryMs ??= elapsed;
          if ('expired' in delivered && delivered.expired !== null && delivered.expired !== undefined) expiredDeliveryMs ??= elapsed;
          sectionMs.push(elapsed);
          sections.push(delivered);
          return Promise.resolve();
        });
    } catch (error) {
      failure = classifyFailure(error, { rejected: probe.rejections > 0 }, probe.rawCause);
    }
    finalizeProbe(probe, actor.expectation, sections);
    return {
      wallMs: performance.now() - begun, workspaceMs, startedMs, upcomingDeliveryMs, expiredDeliveryMs,
      sectionMs, sections, failure,
      verdict: evaluateRun(actor.expectation, { failure, sections, sectionFailures: probe.sectionFailures }), probe,
    };
  });
}

export async function inspectDashboardEntry(
  database: DatabaseService,
  actorName: string,
  factories?: ServiceFactories,
) {
  setActiveTelemetryRuntime(probeRuntime);
  try {
    const actor = dashboardEntryActors.find((candidate) => candidate.name === actorName);
    if (!actor) throw new Error(`Unknown dashboard entry actor ${actorName}`);
    const run = await runDashboardEntry(dashboardFor(database, factories), actor);
    const observation = observe(entryObservationActor(actor), run, { dataset: 'inspection', phase: 'authorization' });
    const mismatches = [
      ...(run.failure ? [`failure ${run.failure.category}`] : []),
      ...(run.verdict === 'complete'
        ? []
        : [`expected route ${actor.expectedRoute}, received ${run.entryRoute ?? 'none'}`]),
    ];
    return {
      observation,
      route: run.entryRoute ?? null,
      verification: { actor: actor.name, checked: true, mismatches, foreign_identifiers: [], detail_identifiers: [] },
    };
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

function entryObservationActor(actor: EntryActor): Pick<Actor, 'name' | 'expectation'> {
  return { name: actor.name, expectation: { kind: 'permitted', sections: [] } };
}

export function runDashboardEntry(
  dashboard: Pick<DashboardOverviewService, 'read'>,
  actor: EntryActor,
): Promise<Run> {
  const probe = newProbe();
  return probes.run(probe, async () => {
    const begun = performance.now();
    const sections: object[] = [];
    const sectionMs: number[] = [];
    let workspaceMs: number | undefined;
    let startedMs: number | undefined;
    let entryRoute: string | undefined;
    let routeResponses = 0;
    let protocolViolation = false;
    let failure: FailureRecord | undefined;
    try {
      await dashboard.read(actor.user, undefined, '/dashboard-overview?entry=login', new AbortController().signal,
        () => {
          startedMs ??= performance.now() - begun;
        },
        (delivered) => {
          const elapsed = performance.now() - begun;
          const keys = Object.keys(delivered);
          const hasRoute = 'route' in delivered;
          const hasWorkspace = 'workspace' in delivered;
          const hasWidget = keys.some((key) => ['upcoming', 'expired', 'overdue', 'summary'].includes(key));
          if (hasWorkspace) {
            workspaceMs ??= elapsed;
            protocolViolation = true;
          }
          if (hasWidget || (!hasRoute && !hasWorkspace)) {
            sectionMs.push(elapsed);
            sections.push(delivered);
            protocolViolation = true;
          }
          if (hasRoute) {
            routeResponses += 1;
            if (routeResponses > 1) protocolViolation = true;
            if (keys.length !== 1 || hasWorkspace || hasWidget) protocolViolation = true;
            const route = (delivered as { route?: unknown }).route;
            if (typeof route !== 'string') protocolViolation = true;
            else entryRoute = route;
          } else {
            protocolViolation = true;
          }
          return Promise.resolve();
        });
    } catch (error) {
      failure = classifyFailure(error, { rejected: probe.rejections > 0 }, probe.rawCause);
    }
    finalizeProbe(probe, { kind: 'permitted', sections: [] }, sections);
    const verdict: Verdict = failure
      ? 'unexpected_failure'
      : routeResponses === 1 && entryRoute === actor.expectedRoute && !protocolViolation
        ? 'complete'
        : 'unexpected_failure';
    return {
      wallMs: performance.now() - begun,
      workspaceMs,
      startedMs,
      sectionMs,
      sections,
      entryRoute,
      failure,
      verdict,
      probe,
    };
  });
}

function digest(run: Run): string {
  const value = run.entryRoute === undefined ? run.sections : { route: run.entryRoute, sections: run.sections };
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

function failurePhase(probe: Probe): string {
  if (probe.rejections > 0) return 'admission';
  return probe.started.filter((name) => name !== 'identity_read').at(-1) ?? 'acquisition';
}

function observe(actor: Pick<Actor, 'name' | 'expectation'>, run: Run, meta: Pick<Observation, 'dataset' | 'phase' | 'workload' | 'round' | 'concurrency'>): Observation {
  const { probe } = run;
  const account = accountSections(actor.expectation.kind === 'permitted' ? actor.expectation.sections : [], run.sections);
  const op = (name: string) => (probe.operations[name] === undefined ? null : roundMs(probe.operations[name]));
  const phase = (name: Phase) => (probe.phases[name][0] === undefined ? null : roundMs(probe.phases[name][0]));
  return {
    actor: actor.name,
    ...meta,
    verdict: run.verdict,
    ...(run.failure ? { failure: run.failure, failure_phase: failurePhase(probe) } : {}),
    sections_emitted: account.emitted.length,
    sections_populated: account.populated.length,
    sections_degraded: account.degraded,
    section_failures: probe.sectionFailures,
    recoveries: probe.recoveries,
    wall_ms: roundMs(run.wallMs),
    stream_start_ms: run.startedMs === undefined ? null : roundMs(run.startedMs),
    workspace_delivery_ms: run.workspaceMs === undefined ? null : roundMs(run.workspaceMs),
    identity_bind_ms: op('identity_bind'),
    credential_gate_ms: op('credential_gate'),
    dashboard_entry_ms: op('dashboard_entry'),
    customer_workspace_ms: op('customer_workspace'),
    first_section_ms: run.sectionMs[0] === undefined ? null : roundMs(run.sectionMs[0]),
    upcoming_ms: op('dashboard_upcoming'),
    expired_ms: op('dashboard_expired_overdue') ?? op('dashboard_expired'),
    deadlines_pair_ms: op('dashboard_deadlines_pair'),
    upcoming_delivery_ms: run.upcomingDeliveryMs === undefined ? null : roundMs(run.upcomingDeliveryMs),
    expired_delivery_ms: run.expiredDeliveryMs === undefined ? null : roundMs(run.expiredDeliveryMs),
    cash_ms: op('dashboard_cash_summary'),
    admission_ms: phase('admission'),
    acquire_ms: phase('acquire'),
    transaction_ms: op('identity_read'),
    finish_ms: phase('finish'),
    statements: probe.statements,
    transactions: probe.transactions,
    admission_rejections: probe.rejections,
    database_timeouts: probe.timeouts,
    unexpected_reports: probe.reported,
    pool_in_use_max: probe.poolInUse,
    pool_waiting_max: probe.poolWaiting,
    digest: digest(run),
  };
}

function numbers(entries: Observation[], field: keyof Observation): number[] {
  return entries.flatMap((entry) => {
    const value = entry[field];
    return typeof value === 'number' ? [value] : [];
  });
}

export function summarizeObservations(observations: Observation[]) {
  const acceptable = observations.filter((entry) => isAcceptable(entry.verdict));
  const failed = observations.filter((entry) => !isAcceptable(entry.verdict));
  const verdicts: Record<string, number> = {};
  const failures: Record<string, number> = {};
  for (const entry of observations) {
    verdicts[entry.verdict] = (verdicts[entry.verdict] ?? 0) + 1;
    if (entry.failure && entry.verdict !== 'expected_denial') {
      const key = `${entry.failure.category}${entry.failure.cause ? `:${entry.failure.cause}` : ''}`;
      failures[key] = (failures[key] ?? 0) + 1;
    }
  }
  const mean = (field: keyof Observation) => roundMs(numbers(observations, field).reduce((sum, value) => sum + value, 0) / Math.max(observations.length, 1));
  return {
    attempts: observations.length,
    acceptable: acceptable.length,
    unacceptable: failed.length,
    verdicts,
    failures_by_category: failures,
    recoveries: observations.reduce((sum, entry) => sum + entry.recoveries.length, 0),
    unexpected_reports: observations.reduce((sum, entry) => sum + entry.unexpected_reports, 0),
    distinct_digests: new Set(acceptable.map((entry) => entry.digest)).size,
    wall_acceptable: summary(numbers(acceptable, 'wall_ms')),
    wall_unacceptable: summary(numbers(failed, 'wall_ms')),
    stream_start: summary(numbers(acceptable, 'stream_start_ms')),
    workspace_delivery: summary(numbers(acceptable, 'workspace_delivery_ms')),
    identity_bind: summary(numbers(acceptable, 'identity_bind_ms')),
    credential_gate: summary(numbers(acceptable, 'credential_gate_ms')),
    dashboard_entry: summary(numbers(acceptable, 'dashboard_entry_ms')),
    customer_workspace: summary(numbers(acceptable, 'customer_workspace_ms')),
    first_section: summary(numbers(acceptable, 'first_section_ms')),
    upcoming: summary(numbers(acceptable, 'upcoming_ms')),
    expired: summary(numbers(acceptable, 'expired_ms')),
    deadlines_pair: summary(numbers(acceptable, 'deadlines_pair_ms')),
    upcoming_delivery: summary(numbers(acceptable, 'upcoming_delivery_ms')),
    expired_delivery: summary(numbers(acceptable, 'expired_delivery_ms')),
    cash_summary: summary(numbers(acceptable, 'cash_ms')),
    admission: summary(numbers(observations, 'admission_ms')),
    acquire: summary(numbers(observations, 'acquire_ms')),
    transaction: summary(numbers(observations, 'transaction_ms')),
    finish: summary(numbers(observations, 'finish_ms')),
    statements_per_attempt: mean('statements'),
    transactions_per_attempt: mean('transactions'),
  };
}

function actorNamed(name: string): Actor {
  const actor = dashboardActors.find((candidate) => candidate.name === name);
  if (!actor) throw new Error(`Unknown dashboard actor ${name}`);
  return actor;
}

export type Verification = { actor: string; checked: boolean; mismatches: string[]; foreign_identifiers: string[]; detail_identifiers: string[] };

async function verifyRun(admin: Admin, actor: Actor, run: Run): Promise<Verification> {
  const { expectation } = actor;
  if (expectation.kind === 'denied') {
    return { actor: actor.name, checked: true, mismatches: run.verdict === 'expected_denial' ? [] : [`verdict ${run.verdict}`], foreign_identifiers: [], detail_identifiers: [] };
  }
  if (run.verdict !== 'complete') return { actor: actor.name, checked: false, mismatches: [`verdict ${run.verdict}`], foreign_identifiers: [], detail_identifiers: [] };
  const mismatches: string[] = [];
  const delivered: Record<string, unknown> = Object.assign({}, ...run.sections);
  for (const key of ['upcoming', 'expired', 'overdue'] as const) {
    if (!expectation.sections.includes(key)) continue;
    const section = delivered[key];
    if (typeof section !== 'object' || section === null || !('items' in section) || !Array.isArray(section.items)) {
      mismatches.push(`${key}: unexpected section shape`);
    } else if (section.items.length > 6) {
      mismatches.push(`${key}: more than the page limit`);
    }
  }
  if (expectation.sections.includes('summary')) {
    const oracle = await loadSummaryOracle(admin, actor.organization, actor.visibleSites ?? null);
    mismatches.push(...compareSummary(delivered.summary as Parameters<typeof compareSummary>[0], oracle));
  } else if ('summary' in delivered) {
    mismatches.push('summary delivered to an actor without cash-summary access');
  }
  const foreign = await foreignIdentifiers(admin, actor.organization, actor.forbiddenSites, run.sections);
  const detail = actor.summaryOnly ? await detailIdentifiers(admin, run.sections) : [];
  return { actor: actor.name, checked: true, mismatches, foreign_identifiers: foreign, detail_identifiers: detail };
}

const withheldFromSummaryOnly = ['periods.read', 'payments.read', 'payments.collect'];

export async function verifyAccess(admin: Admin, actor: Actor): Promise<string[]> {
  if (!actor.access) return [];
  const found = await effectiveAccess(admin, actor.organization, actor.user.id);
  if (found.length !== 1 || !found[0]) return [`${actor.name}: expected one staff membership, found ${found.length}`];
  const [membership] = found;
  const mismatches: string[] = [];
  const same = (label: string, actual: readonly string[], declared: readonly string[]) => {
    if ([...actual].sort().join() !== [...declared].sort().join()) mismatches.push(`${actor.name} ${label}: ${actual.join('|')} != ${declared.join('|')}`);
  };
  same('permissions', membership.permissions, actor.access.permissions);
  same('active sites', membership.activeAssignedSites, actor.access.activeSites);
  same('revoked sites', membership.revokedAssignedSites, actor.access.revokedSites);
  if (membership.revoked !== actor.access.revoked) mismatches.push(`${actor.name} revoked flag differs`);
  if (actor.summaryOnly) {
    for (const key of withheldFromSummaryOnly) {
      if (membership.permissions.includes(key)) mismatches.push(`${actor.name} unexpectedly holds ${key}`);
    }
  }
  return mismatches;
}

export type DashboardContext = {
  admin: Admin;
  database: DatabaseService;
  freshDatabase: () => DatabaseService;
  dataset: string;
  scale: Scale;
  statistics: boolean;
};

const performanceActors = dashboardActors.filter((actor) => actor.kind === 'performance');

export async function measureDashboardLifecycle(context: DashboardContext) {
  const { admin, database, freshDatabase, dataset, scale } = context;
  setActiveTelemetryRuntime(probeRuntime);
  try {
    const dashboard = dashboardFor(database);
    const deadlineReads = deadlineReadsOf(dashboard);
    const verification: Verification[] = [];
    const access: string[] = [];
    for (const actor of dashboardActors) access.push(...await verifyAccess(admin, actor));
    const cold: Observation[] = [];
    for (const actor of performanceActors) {
      const fresh = freshDatabase();
      try {
        const run = await runDashboard(dashboardFor(fresh), actor);
        cold.push(observe(actor, run, { dataset, phase: 'cold' }));
        verification.push(await verifyRun(admin, actor, run));
      } finally {
        await fresh.onModuleDestroy();
      }
    }

    const warm: Record<string, { observations: Observation[]; summary: ReturnType<typeof summarizeObservations> }> = {};
    const references = new Map<string, string>();
    const delivered: Record<string, object[]> = {};
    for (const actor of performanceActors) {
      for (let run = 0; run < scale.warmupRuns; run += 1) await runDashboard(dashboard, actor);
      const observations: Observation[] = [];
      let last: Run | undefined;
      for (let run = 0; run < scale.warmRuns; run += 1) {
        last = await runDashboard(dashboard, actor);
        observations.push(observe(actor, last, { dataset, phase: 'warm', round: run }));
      }
      if (last) {
        verification.push(await verifyRun(admin, actor, last));
        if (last.verdict === 'complete') references.set(actor.name, digest(last));
        delivered[actor.name] = last.sections;
      }
      warm[actor.name] = { observations, summary: summarizeObservations(observations) };
    }

    const authorization: Record<string, { observations: Observation[]; summary: ReturnType<typeof summarizeObservations> }> = {};
    for (let pass = 0; pass < authorizationPasses; pass += 1) {
      const offset = pass * 3;
      const order = dashboardActors.map((_actor, index) => dashboardActors[(index + offset) % dashboardActors.length] as Actor);
      for (const actor of order) {
        const run = await runDashboard(dashboard, actor);
        const observation = observe(actor, run, { dataset, phase: 'authorization', round: pass });
        (authorization[actor.name] ??= { observations: [], summary: summarizeObservations([]) }).observations.push(observation);
        verification.push(await verifyRun(admin, actor, run));
        if (actor.kind === 'authorization' && run.verdict === 'complete') delivered[actor.name] = run.sections;
        if (run.verdict === 'complete' && !references.has(actor.name)) references.set(actor.name, digest(run));
        if (run.verdict === 'complete' && references.get(actor.name) !== digest(run)) {
          verification.push({ actor: actor.name, checked: true, mismatches: [`authorization pass ${pass}: result differs from the validated reference`], foreign_identifiers: [], detail_identifiers: [] });
        }
      }
    }
    for (const entry of Object.values(authorization)) entry.summary = summarizeObservations(entry.observations);
    const entry: Observation[] = [];
    for (const actor of dashboardEntryActors) {
      const run = await runDashboardEntry(dashboard, actor);
      const observation = observe(entryObservationActor(actor), run, { dataset, phase: 'authorization' });
      entry.push(observation);
      if (run.verdict !== 'complete') {
        verification.push({
          actor: actor.name,
          checked: true,
          mismatches: [`expected route ${actor.expectedRoute}, received ${run.entryRoute ?? 'none'}`],
          foreign_identifiers: [],
          detail_identifiers: [],
        });
      }
    }
    return { dataset, deadline_reads: deadlineReads, cold, warm, authorization, entry, access, verification, references: Object.fromEntries(references), delivered };
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

async function runtimeTotals(admin: Admin) {
  const [row] = await admin<{ calls: string; plan: number; exec: number; hit: string; read: string }[]>`
    SELECT coalesce(sum(calls), 0)::text AS calls, coalesce(sum(total_plan_time), 0) AS plan,
      coalesce(sum(total_exec_time), 0) AS exec, coalesce(sum(shared_blks_hit), 0)::text AS hit,
      coalesce(sum(shared_blks_read), 0)::text AS read
    FROM pg_stat_statements WHERE userid = 'gymtrack_runtime'::regrole AND toplevel`;
  return {
    calls: Number(row?.calls ?? 0), plan: Number(row?.plan ?? 0), exec: Number(row?.exec ?? 0),
    hit: Number(row?.hit ?? 0), read: Number(row?.read ?? 0),
  };
}

export async function measureDashboardLadder(
  context: DashboardContext,
  references: Record<string, string>,
  options: { levels: readonly number[]; rounds: number; workloads: readonly Workload[] },
) {
  const { admin, database, dataset, statistics } = context;
  setActiveTelemetryRuntime(probeRuntime);
  try {
    const dashboard = dashboardFor(database);
    const cells = [];
    for (const workload of options.workloads) {
      const names = workloads[workload];
      for (const level of options.levels) {
        const before = statistics ? await runtimeTotals(admin) : undefined;
        const observations: Observation[] = [];
        const mismatches: string[] = [];
        const roundDurations: number[] = [];
        for (let round = 0; round < options.rounds; round += 1) {
          const started = performance.now();
          const results = await Promise.all(Array.from({ length: level }, async (_unused, index) => {
            const actor = actorNamed(names[(round + index) % names.length]);
            return { actor, run: await runDashboard(dashboard, actor) };
          }));
          roundDurations.push(performance.now() - started);
          for (const { actor, run } of results) {
            observations.push(observe(actor, run, { dataset, phase: 'concurrent', workload, round, concurrency: level }));
            const reference = references[actor.name];
            if (run.verdict === 'complete' && reference !== undefined && digest(run) !== reference) {
              mismatches.push(`${actor.name} round ${round}`);
            }
          }
        }
        const after = statistics ? await runtimeTotals(admin) : undefined;
        const recovery: Observation[] = [];
        const recoveryVerifications: Verification[] = [];
        const recoveryProblems: string[] = [];
        for (let attempt = 0; attempt < recoveryAttempts; attempt += 1) {
          for (const name of recoveryActors) {
            const actor = actorNamed(name);
            const run = await runDashboard(dashboard, actor);
            const observation = observe(actor, run, { dataset, phase: 'recovery', workload, concurrency: level, round: attempt });
            const verification = await verifyRun(admin, actor, run);
            recovery.push(observation);
            recoveryVerifications.push(verification);
            recoveryProblems.push(...recoveryFailures({
              label: `${actor.name} attempt ${attempt}`,
              denied: actor.expectation.kind === 'denied',
              observation,
              verification,
              reference: references[actor.name],
            }));
          }
        }
        const seconds = roundDurations.reduce((sum, value) => sum + value, 0) / 1000;
        const count = (verdicts: readonly string[]) => observations.filter((entry) => verdicts.includes(entry.verdict)).length;
        const rate = (value: number) => (seconds > 0 ? roundMs(value / seconds) : null);
        const perAttempt = Math.max(observations.length, 1);
        cells.push({
          workload,
          level,
          rounds: options.rounds,
          summary: summarizeObservations(observations),
          round: summary(roundDurations),
          rates: {
            attempted_per_s: rate(observations.length),
            completed_per_s: rate(count(['complete'])),
            expected_denials_per_s: rate(count(['expected_denial'])),
            unexpected_failures_per_s: rate(count(['unexpected_failure', 'unexpected_success', 'data_exposed'])),
            degraded_per_s: rate(count(['partial'])),
          },
          digest_mismatches: mismatches,
          database: before && after ? {
            statements: after.calls - before.calls,
            planning_ms_per_attempt: roundMs((after.plan - before.plan) / perAttempt),
            execution_ms_per_attempt: roundMs((after.exec - before.exec) / perAttempt),
            shared_hit_per_attempt: Math.round((after.hit - before.hit) / perAttempt),
            shared_read_per_attempt: Math.round((after.read - before.read) / perAttempt),
          } : null,
          recovery: {
            actors: recoveryActors,
            attempts: recoveryAttempts,
            failures: recoveryProblems,
            wall: summary(recovery.map((entry) => entry.wall_ms)),
            observations: recovery,
            verifications: recoveryVerifications,
          },
          observations,
        });
      }
    }
    return cells;
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

export const dashboardPlanTargets = dashboardActors
  .filter((actor) => actor.name === 'owner' || actor.name === 'site_restricted_summary_role')
  .map((actor) => ({
    name: `dashboard.${actor.name}`,
    run: (database: DatabaseService) => runDashboard(dashboardFor(database), actor).then((run) => {
      deepStrictEqual(run.verdict, 'complete');
      return run.sections;
    }),
  }));

type Counter = {
  label: string; calls: number; rows: number; plan: number; exec: number;
  hit: number; read: number; tempRead: number; tempWritten: number;
};

async function snapshot(admin: Admin): Promise<Map<string, Counter>> {
  const rows = await admin<{
    queryid: string; label: string; calls: string; rows: string; plan: number; exec: number;
    hit: string; read: string; temp_read: string; temp_written: string;
  }[]>`SELECT queryid::text, left(regexp_replace(query, '\\s+', ' ', 'g'), 80) AS label, calls::text, rows::text,
      total_plan_time AS plan, total_exec_time AS exec, shared_blks_hit::text AS hit, shared_blks_read::text AS read,
      temp_blks_read::text AS temp_read, temp_blks_written::text AS temp_written
    FROM pg_stat_statements WHERE userid = 'gymtrack_runtime'::regrole AND toplevel`;
  return new Map(rows.map((row) => [row.queryid, {
    label: row.label, calls: Number(row.calls), rows: Number(row.rows), plan: Number(row.plan), exec: Number(row.exec),
    hit: Number(row.hit), read: Number(row.read), tempRead: Number(row.temp_read), tempWritten: Number(row.temp_written),
  }]));
}

function difference(before: Map<string, Counter>, after: Map<string, Counter>): Map<string, Counter> {
  const changed = new Map<string, Counter>();
  for (const [queryid, current] of after) {
    const previous = before.get(queryid);
    if (current.calls - (previous?.calls ?? 0) <= 0) continue;
    changed.set(queryid, {
      label: current.label,
      calls: current.calls - (previous?.calls ?? 0),
      rows: current.rows - (previous?.rows ?? 0),
      plan: current.plan - (previous?.plan ?? 0),
      exec: current.exec - (previous?.exec ?? 0),
      hit: current.hit - (previous?.hit ?? 0),
      read: current.read - (previous?.read ?? 0),
      tempRead: current.tempRead - (previous?.tempRead ?? 0),
      tempWritten: current.tempWritten - (previous?.tempWritten ?? 0),
    });
  }
  return changed;
}

const controlStatement = /^\s*(?:begin|commit|rollback|savepoint|release savepoint)\b/i;

function statementRow(queryid: string, counter: Counter, runs: number) {
  return {
    queryid,
    label: counter.label,
    calls_per_run: roundMs(counter.calls / runs),
    rows_per_call: roundMs(counter.rows / counter.calls),
    planning_ms_per_call: roundMs(counter.plan / counter.calls),
    execution_ms_per_call: roundMs(counter.exec / counter.calls),
    shared_hit_per_call: Math.round(counter.hit / counter.calls),
    shared_read_per_call: Math.round(counter.read / counter.calls),
    temp_blocks_read_per_call: Math.round(counter.tempRead / counter.calls),
    temp_blocks_written_per_call: Math.round(counter.tempWritten / counter.calls),
  };
}

export function describeStatements(changed: Map<string, Counter>, runs: number, exclude?: Map<string, Counter>) {
  const counted = [...changed].filter(([queryid, counter]) => !controlStatement.test(counter.label) && !exclude?.has(queryid));
  const control = [...changed].filter(([, counter]) => controlStatement.test(counter.label));
  return {
    observed_per_run: roundMs(counted.reduce((sum, [, counter]) => sum + counter.calls, 0) / runs),
    control_per_run: roundMs(control.reduce((sum, [, counter]) => sum + counter.calls, 0) / runs),
    control_statements: control
      .map(([queryid, counter]) => ({ queryid, label: counter.label, calls_per_run: roundMs(counter.calls / runs) }))
      .sort((left, right) => left.label.localeCompare(right.label)),
    statements: counted
      .sort((left, right) => right[1].plan + right[1].exec - left[1].plan - left[1].exec)
      .map(([queryid, counter]) => statementRow(queryid, counter, runs)),
  };
}

export type StatementActorShape = { sections: readonly SectionKey[]; owner: boolean; builtInRole: boolean };

export function statementSectionsForStrategy(strategy: DeadlineReadStrategy, sections: readonly SectionKey[]): SectionName[] {
  const selected: SectionName[] = [];
  const deadlines = sections.includes('upcoming') || sections.includes('expired');
  if (deadlines) {
    if (strategy === 'paired') selected.push('deadlines');
    else selected.push(...(['upcoming', 'expired'] as const).filter((section) => sections.includes(section)));
  }
  if (sections.includes('summary')) selected.push('summary');
  return selected;
}

export function expectedSectionStatements(strategy: DeadlineReadStrategy, section: SectionName, shape: StatementActorShape): number {
  if (section === 'deadlines') return strategy === 'paired' && (shape.sections.includes('upcoming') || shape.sections.includes('expired')) ? 1 : 0;
  if (section === 'upcoming' || section === 'expired') return shape.sections.includes(section) ? 1 : 0;
  return shape.sections.includes('summary') ? 1 + (shape.owner ? 1 : 0) : 0;
}

export function expectedDashboardStatements(strategy: DeadlineReadStrategy, shape: StatementActorShape): number {
  const hasDeadlines = shape.sections.includes('upcoming') || shape.sections.includes('expired');
  const deadlines = hasDeadlines ? (strategy === 'paired' ? 1 : 2) + (shape.builtInRole ? 0 : 1) : 0;
  const summary = shape.sections.includes('summary') ? 1 + (shape.owner || hasDeadlines ? 1 : 0) : 0;
  return 2 + deadlines + summary;
}

type StatementCountFields = {
  expected_per_run: number;
  observed_per_run: number;
  probe_per_run: number;
  probe_matches: boolean;
  counts_match: boolean;
};

export function statementCountStatus(expected: number, observed: number, probe: number): StatementCountFields {
  const probeMatches = probe === expected;
  return {
    expected_per_run: expected,
    observed_per_run: observed,
    probe_per_run: probe,
    probe_matches: probeMatches,
    counts_match: observed === expected && probeMatches,
  };
}

function operationCounts(startedLists: readonly (readonly string[])[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const started of startedLists) {
    for (const name of started) counts[name] = (counts[name] ?? 0) + 1;
  }
  return counts;
}

function subtractOperationCounts(after: Record<string, number>, before: Record<string, number>): Record<string, number> {
  const remaining: Record<string, number> = {};
  for (const [name, calls] of Object.entries(after)) {
    const differenceCalls = calls - (before[name] ?? 0);
    if (differenceCalls > 0) remaining[name] = differenceCalls;
  }
  return remaining;
}

function perRunOperations(counts: Record<string, number>, runs: number) {
  return Object.fromEntries(
    Object.entries(counts)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, calls]) => [name, roundMs(calls / runs)]),
  );
}

const pairedRecoveryOperations = new Set(['dashboard_upcoming', 'dashboard_expired']);

export function fallbackRecoveryOperations(counts: Record<string, number>, strategy: DeadlineReadStrategy): Record<string, number> {
  const selected: Record<string, number> = {};
  for (const [name, calls] of Object.entries(counts)) {
    if (
      /(?:fallback|recovery|retry)/i.test(name)
      || name === 'payments_summary_rows'
      || name === 'dashboard_overdue'
      || (strategy === 'paired' && pairedRecoveryOperations.has(name))
    ) selected[name] = calls;
  }
  return selected;
}

type StatementCountMeasurement = ReturnType<typeof describeStatements> & StatementCountFields & {
  operations_per_run: Record<string, number>;
  fallback_recovery_per_run: Record<string, number>;
  fallback_recovery_calls_per_run: number;
};

async function isolatedRequest(database: DatabaseService, actor: Actor, section: SectionName | undefined) {
  const observed = observedDatabase(database);
  const gate = new CredentialGateService(observed);
  const deadlines = new MembershipDeadlinesService(observed, rollout, gate);
  const financial = new FinancialReadService(observed, rollout, gate);
  const previewRead = typeof deadlines.readPreviewPage === 'function'
    ? deadlines.readPreviewPage.bind(deadlines)
    : deadlines.readPage.bind(deadlines);
  const pairedService: PairedDeadlinesReader = deadlines;
  const pairedPreview = pairedService.readDashboardPreviews;
  const pairedRead = typeof pairedPreview === 'function' ? pairedPreview.bind(deadlines) : undefined;
  const dashboardCashRead = typeof financial.readDashboardCashSummary === 'function'
    ? financial.readDashboardCashSummary.bind(financial)
    : financial.readSummary.bind(financial);
  const probe = newProbe();
  await probes.run(probe, () => gate.withAllowedIdentityRead(actor.user, async (tx) => {
    const scope = await resolveScope(tx, actor.user.id, actor.organization);
    if (section === 'upcoming') await tx.transaction((inner) => previewRead(inner, scope, { view: 'upcoming' }, { limit: 6, offset: 0 }));
    if (section === 'expired') {
      const page = { limit: 6, offset: 0 };
      const sendsOverdue = actor.expectation.kind === 'permitted' && actor.expectation.sections.includes('overdue');
      await tx.transaction<unknown>((inner) => sendsOverdue
        ? deadlines.readLatePreviewPages(inner, scope, page)
        : previewRead(inner, scope, { view: 'expired' }, page));
    }
    if (section === 'deadlines') {
      if (!pairedRead) throw new Error('Paired dashboard deadline read is unavailable');
      await tx.transaction((inner) => runObservedDatabaseTransaction('dashboard_deadlines_pair', () => pairedRead(inner, scope)));
    }
    if (section === 'summary') await tx.transaction((inner) => dashboardCashRead(inner, scope));
  }, { acquisitionTimeoutMs: 2_000, statementTimeoutMs: 5_000, lockTimeoutMs: 2_000, signal: new AbortController().signal }));
  return probe;
}

export async function measureDashboardStatements(admin: Admin, database: DatabaseService, runs: number) {
  const dashboard = dashboardFor(database);
  const strategy = deadlineReadsOf(dashboard);
  const results: Record<string, {
    runs: number;
    deadline_reads: DeadlineReadStrategy;
    verdicts: Verdict[];
    total: StatementCountMeasurement;
    sections: Record<string, StatementCountMeasurement>;
    sequential_reference?: Record<string, StatementCountMeasurement>;
  }> = {};
  setActiveTelemetryRuntime(probeRuntime);
  try {
    for (const actor of performanceActors.filter((candidate) => candidate.expectation.kind === 'permitted')) {
      await runDashboard(dashboard, actor);
      const before = await snapshot(admin);
      const verdicts: Verdict[] = [];
      const probesCollected: Probe[] = [];
      let logged = 0;
      for (let run = 0; run < runs; run += 1) {
        const result = await runDashboard(dashboard, actor);
        verdicts.push(result.verdict);
        logged += result.probe.statements;
        probesCollected.push(result.probe);
      }
      const totalDiff = difference(before, await snapshot(admin));
      const describedTotal = describeStatements(totalDiff, runs);
      const totalOperations = operationCounts(probesCollected.map((probe) => probe.started));
      const totalFallback = fallbackRecoveryOperations(totalOperations, strategy);
      const shape: StatementActorShape = {
        sections: actor.expectation.kind === 'permitted' ? actor.expectation.sections : [],
        owner: actor.ownerRole === true,
        builtInRole: actor.access === undefined,
      };
      const expectedTotal = expectedDashboardStatements(strategy, shape);
      const total: StatementCountMeasurement = {
        ...describedTotal,
        ...statementCountStatus(expectedTotal, describedTotal.observed_per_run, roundMs(logged / runs)),
        operations_per_run: perRunOperations(totalOperations, runs),
        fallback_recovery_per_run: perRunOperations(totalFallback, runs),
        fallback_recovery_calls_per_run: roundMs(Object.values(totalFallback).reduce((sum, calls) => sum + calls, 0) / runs),
      };
      const baseline = async (section: SectionName | undefined) => {
        await isolatedRequest(database, actor, section);
        const start = await snapshot(admin);
        let statements = 0;
        const collected: Probe[] = [];
        for (let run = 0; run < runs; run += 1) {
          const probe = await isolatedRequest(database, actor, section);
          statements += probe.statements;
          collected.push(probe);
        }
        const diff = difference(start, await snapshot(admin));
        return { statements: statements / runs, probes: collected, diff };
      };
      const scopeOnly = await baseline(undefined);
      const scopeOperations = operationCounts(scopeOnly.probes.map((probe) => probe.started));
      const measureSection = async (section: SectionName, sectionStrategy: DeadlineReadStrategy) => {
        const measured = await baseline(section);
        const described = describeStatements(measured.diff, runs, scopeOnly.diff);
        const sectionOperations = subtractOperationCounts(operationCounts(measured.probes.map((probe) => probe.started)), scopeOperations);
        const fallback = fallbackRecoveryOperations(sectionOperations, sectionStrategy);
        const expected = expectedSectionStatements(sectionStrategy, section, shape);
        const measurement: StatementCountMeasurement = {
          ...described,
          ...statementCountStatus(expected, described.observed_per_run, roundMs(measured.statements - scopeOnly.statements)),
          operations_per_run: perRunOperations(sectionOperations, runs),
          fallback_recovery_per_run: perRunOperations(fallback, runs),
          fallback_recovery_calls_per_run: roundMs(Object.values(fallback).reduce((sum, calls) => sum + calls, 0) / runs),
        };
        return measurement;
      };
      const sections: Record<string, StatementCountMeasurement> = {};
      for (const section of statementSectionsForStrategy(strategy, shape.sections)) {
        sections[section] = await measureSection(section, strategy);
      }
      const sequentialReference: Record<string, StatementCountMeasurement> = {};
      if (strategy === 'paired' && (shape.sections.includes('upcoming') || shape.sections.includes('expired'))) {
        for (const section of ['upcoming', 'expired'] as const) {
          if (shape.sections.includes(section)) sequentialReference[section] = await measureSection(section, 'sequential');
        }
      }
      results[actor.name] = {
        runs,
        deadline_reads: strategy,
        verdicts,
        total,
        sections,
        ...(Object.keys(sequentialReference).length > 0 ? { sequential_reference: sequentialReference } : {}),
      };
    }
    return results;
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

export type DashboardMeasurement = Awaited<ReturnType<typeof measureDashboardLifecycle>>;
export type LadderCells = Awaited<ReturnType<typeof measureDashboardLadder>>;
export type StatementMeasurement = Awaited<ReturnType<typeof measureDashboardStatements>>;

type StatementCountCheck = Pick<StatementCountFields, 'expected_per_run' | 'observed_per_run' | 'counts_match'> & {
  probe_per_run?: number;
};

export function statementAcceptanceFailures(statements: Record<string, {
  verdicts: readonly Verdict[];
  total: StatementCountCheck;
  sections: Record<string, StatementCountCheck>;
  sequential_reference?: Record<string, StatementCountCheck>;
}>): string[] {
  const failures: string[] = [];
  const mismatch = (label: string, entry: StatementCountCheck) => {
    if (entry.counts_match) return;
    const probe = entry.probe_per_run === undefined ? '' : ` probe ${entry.probe_per_run}`;
    failures.push(`${label}: expected ${entry.expected_per_run} observed ${entry.observed_per_run}${probe}`);
  };
  for (const [actor, measured] of Object.entries(statements)) {
    if (measured.verdicts.some((verdict) => verdict !== 'complete')) failures.push(`statements ${actor}: unacceptable invocation`);
    mismatch(`statements ${actor}`, measured.total);
    for (const [section, entry] of Object.entries(measured.sections)) mismatch(`statements ${actor} ${section}`, entry);
    for (const [section, entry] of Object.entries(measured.sequential_reference ?? {})) mismatch(`statements ${actor} reference ${section}`, entry);
  }
  return failures;
}

export function dashboardAcceptanceFailures(
  lifecycle: DashboardMeasurement,
  ladder: LadderCells,
  statements: StatementMeasurement,
  expected: { warmRuns: number; ladder: { levels: readonly number[]; rounds: number; workloads: readonly string[] }; statements: boolean },
): string[] {
  const failures: string[] = [];
  const unacceptable = (label: string, entries: Observation[]) => {
    const bad = entries.filter((entry) => !isAcceptable(entry.verdict));
    if (bad.length > 0) failures.push(`${label}: ${bad.length}/${entries.length} unacceptable (${[...new Set(bad.map((entry) => entry.verdict))].join(',')})`);
    const degraded = entries.filter((entry) => entry.section_failures.length > 0 || entry.sections_degraded.length > 0);
    if (degraded.length > 0) {
      const causes = [...new Set(degraded.flatMap((entry) => entry.section_failures.map((failure) => `${failure.section}:${failure.category}`)))];
      failures.push(`${label}: ${degraded.length}/${entries.length} degraded (${causes.join(',') || 'null section'})`);
    }
    const reports = entries.reduce((sum, entry) => sum + entry.unexpected_reports, 0);
    if (reports > 0) failures.push(`${label}: ${reports} unexpected error reports`);
  };
  failures.push(...lifecycleCountFailures(lifecycle, { actors: performanceActors.length, warmRuns: expected.warmRuns }));
  if (Array.isArray(lifecycle.entry)) {
    failures.push(...attemptCountFailures('direct login actors', dashboardEntryActors.length, lifecycle.entry.length));
    for (const entry of lifecycle.entry) {
      if (entry.verdict !== 'complete') failures.push(`direct login ${entry.actor}: verdict ${entry.verdict}`);
      if (entry.workspace_delivery_ms !== null) failures.push(`direct login ${entry.actor}: workspace delivered`);
      if (entry.dashboard_entry_ms === null) failures.push(`direct login ${entry.actor}: dashboard_entry_ms missing`);
      if (entry.unexpected_reports !== 0) failures.push(`direct login ${entry.actor}: ${entry.unexpected_reports} unexpected error reports`);
      if (entry.section_failures.length > 0 || entry.sections_degraded.length > 0) failures.push(`direct login ${entry.actor}: degraded section delivery`);
    }
  }
  failures.push(...lifecycle.access.map((mismatch) => `access ${mismatch}`));
  unacceptable('cold', lifecycle.cold);
  for (const [actor, measured] of Object.entries(lifecycle.warm)) {
    unacceptable(`warm ${actor}`, measured.observations);
    if (measured.summary.distinct_digests > 1) failures.push(`warm ${actor}: ${measured.summary.distinct_digests} distinct results`);
  }
  failures.push(...attemptCountFailures('authorization actors', dashboardActors.length, Object.keys(lifecycle.authorization).length));
  for (const [actor, measured] of Object.entries(lifecycle.authorization)) {
    failures.push(...attemptCountFailures(`authorization ${actor}`, authorizationPasses, measured.observations.length));
    unacceptable(`authorization ${actor}`, measured.observations);
    if (measured.summary.distinct_digests > 1) failures.push(`authorization ${actor}: ${measured.summary.distinct_digests} distinct results`);
  }
  for (const check of lifecycle.verification) {
    if (check.mismatches.length > 0) failures.push(`verification ${check.actor}: ${check.mismatches.slice(0, 3).join('; ')}`);
    if (check.foreign_identifiers.length > 0) failures.push(`verification ${check.actor}: ${check.foreign_identifiers.length} foreign identifiers`);
    if (check.detail_identifiers.length > 0) failures.push(`verification ${check.actor}: ${check.detail_identifiers.length} member, period or payment identifiers in a summary-only response`);
  }
  failures.push(...cellCountFailures(ladder, expected.ladder));
  for (const cell of ladder) {
    const label = `concurrency ${cell.workload} x${cell.level}`;
    unacceptable(label, cell.observations);
    if (cell.digest_mismatches.length > 0) failures.push(`${label}: ${cell.digest_mismatches.length} result mismatches`);
    failures.push(...attemptCountFailures(`${label} recovery`, recoveryActors.length * recoveryAttempts, cell.recovery.observations.length));
    failures.push(...cell.recovery.failures.map((failure) => `${label} recovery ${failure}`));
  }
  if (expected.statements) {
    failures.push(...attemptCountFailures('statement actors', performanceActors.filter((actor) => actor.expectation.kind === 'permitted').length, Object.keys(statements).length));
  }
  failures.push(...statementAcceptanceFailures(statements));
  return failures;
}
