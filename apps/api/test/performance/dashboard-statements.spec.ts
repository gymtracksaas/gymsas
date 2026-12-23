import { describe, expect, it } from 'vitest';

import type { DashboardOverviewService } from '../../src/dashboard-overview/dashboard-overview.service.js';
import { sectionFailure } from './dashboard-outcome.js';
import {
  dashboardAcceptanceFailures,
  dashboardEntryActors,
  describeStatements,
  expectedDashboardStatements,
  expectedSectionStatements,
  fallbackRecoveryOperations,
  parseDeadlineReads,
  runDashboardEntry,
  statementAcceptanceFailures,
  statementCountStatus,
  statementSectionsForStrategy,
  type StatementActorShape,
} from './dashboard-scenarios.js';

function statementCounter(label: string, calls = 1) {
  return { label, calls, rows: calls, plan: 0, exec: 0, hit: 0, read: 0, tempRead: 0, tempWritten: 0 };
}

describe('dashboard statement accounting', () => {
  it('counts application SET and SHOW statements while excluding transaction control and savepoints', () => {
    const changed = new Map([
      ['timeout-5000', statementCounter("SET LOCAL statement_timeout = '5000ms'")],
      ['timeout-2000', statementCounter("SET LOCAL statement_timeout = '2000ms'", 2)],
      ['show', statementCounter('SHOW statement_timeout')],
      ['query', statementCounter('SELECT 1', 3)],
      ['begin', statementCounter('BEGIN')],
      ['commit', statementCounter('COMMIT')],
      ['rollback', statementCounter('ROLLBACK')],
      ['savepoint', statementCounter('SAVEPOINT sp1')],
      ['release', statementCounter('RELEASE SAVEPOINT sp1')],
      ['rollback-to', statementCounter('ROLLBACK TO SAVEPOINT sp1')],
    ]);

    const described = describeStatements(changed, 2);

    expect(described.observed_per_run).toBe(3.5);
    expect(described.control_per_run).toBe(3);
    expect(described.statements.map((statement) => statement.label)).toEqual([
      "SET LOCAL statement_timeout = '5000ms'",
      "SET LOCAL statement_timeout = '2000ms'",
      'SHOW statement_timeout',
      'SELECT 1',
    ]);
    expect(described.statements.map((statement) => statement.calls_per_run)).toEqual([0.5, 1, 0.5, 1.5]);
    expect(described.control_statements.map((statement) => statement.label)).toEqual([
      'BEGIN',
      'COMMIT',
      'RELEASE SAVEPOINT sp1',
      'ROLLBACK',
      'ROLLBACK TO SAVEPOINT sp1',
      'SAVEPOINT sp1',
    ]);
    expect(described.control_statements.every((statement) => statement.calls_per_run === 0.5)).toBe(true);
  });

  it('excludes scope baseline query ids from section statement counts', () => {
    const scope = new Map([
      ['scope-query', statementCounter('SELECT scope')],
      ['scope-timeout', statementCounter("SET LOCAL statement_timeout = '5000ms'")],
    ]);
    const changed = new Map([
      ...scope,
      ['section-query', statementCounter('SELECT section', 2)],
      ['section-timeout', statementCounter("SET LOCAL statement_timeout = '2000ms'")],
    ]);

    const described = describeStatements(changed, 1, scope);

    expect(described.observed_per_run).toBe(3);
    expect(described.statements.map((statement) => statement.label)).toEqual([
      'SELECT section',
      "SET LOCAL statement_timeout = '2000ms'",
    ]);
  });

  it('shows the paired query and timeout setup once while separating savepoint controls', () => {
    const described = describeStatements(new Map([
      ['timeout', statementCounter("SET LOCAL statement_timeout = '2000ms'")],
      ['paired', statementCounter('WITH deadlines AS (SELECT 1) SELECT upcoming, expired')],
      ['savepoint', statementCounter('SAVEPOINT sp1')],
      ['release', statementCounter('RELEASE SAVEPOINT sp1')],
    ]), 1);

    expect(described.observed_per_run).toBe(2);
    expect(described.statements.map((statement) => statement.label)).toEqual([
      "SET LOCAL statement_timeout = '2000ms'",
      'WITH deadlines AS (SELECT 1) SELECT upcoming, expired',
    ]);
    expect(described.control_per_run).toBe(2);
    expect(described.control_statements.map((statement) => statement.label)).toEqual(['RELEASE SAVEPOINT sp1', 'SAVEPOINT sp1']);
  });
});

describe('dashboard deadline read strategy and expected statements', () => {
  const owner: StatementActorShape = { sections: ['upcoming', 'expired', 'overdue', 'summary'], owner: true, builtInRole: true };
  const restricted: StatementActorShape = { sections: ['upcoming', 'expired', 'overdue', 'summary'], owner: false, builtInRole: false };
  const manager: StatementActorShape = { sections: ['upcoming', 'expired', 'overdue'], owner: false, builtInRole: true };
  const summaryOnly: StatementActorShape = { sections: ['summary'], owner: false, builtInRole: false };

  it('parses sequential, pipelined and paired strategies and fails closed on unknown values', () => {
    expect(parseDeadlineReads(undefined)).toBeUndefined();
    expect(parseDeadlineReads('sequential')).toBe('sequential');
    expect(parseDeadlineReads('pipelined')).toBe('pipelined');
    expect(parseDeadlineReads('paired')).toBe('paired');
    for (const invalid of ['', 'parallel', 'PAIRED', ' paired ', 'two-reads']) {
      expect(() => parseDeadlineReads(invalid)).toThrow('GYMTRACK_PERF_DEADLINE_READS must be sequential, pipelined or paired');
    }
  });

  it('expects the recorded sequential baseline and single paired deadline statement counts', () => {
    expect(expectedDashboardStatements('sequential', owner)).toBe(6);
    expect(expectedDashboardStatements('sequential', restricted)).toBe(7);
    expect(expectedDashboardStatements('sequential', manager)).toBe(4);
    expect(expectedDashboardStatements('sequential', summaryOnly)).toBe(3);
    expect(expectedDashboardStatements('pipelined', owner)).toBe(6);
    expect(expectedDashboardStatements('paired', owner)).toBe(5);
    expect(expectedDashboardStatements('paired', restricted)).toBe(6);
    expect(expectedDashboardStatements('paired', manager)).toBe(3);
    expect(expectedDashboardStatements('paired', summaryOnly)).toBe(3);
  });

  it('expects no extra statement for the overdue section', () => {
    for (const shape of [owner, restricted, manager]) {
      const withoutOverdue = { ...shape, sections: shape.sections.filter((section) => section !== 'overdue') };
      expect(expectedDashboardStatements('sequential', shape)).toBe(expectedDashboardStatements('sequential', withoutOverdue));
      expect(statementSectionsForStrategy('sequential', shape.sections)).not.toContain('overdue');
    }
    expect(fallbackRecoveryOperations({ dashboard_upcoming: 1, dashboard_expired_overdue: 1 }, 'sequential')).toEqual({});
    expect(fallbackRecoveryOperations({ dashboard_expired: 1, dashboard_overdue: 1 }, 'sequential')).toEqual({ dashboard_overdue: 1 });
  });

  it('attributes paired execution once and preserves the sequential section reference', () => {
    expect(statementSectionsForStrategy('paired', owner.sections)).toEqual(['deadlines', 'summary']);
    expect(statementSectionsForStrategy('sequential', owner.sections)).toEqual(['upcoming', 'expired', 'summary']);
    expect(statementSectionsForStrategy('pipelined', restricted.sections)).toEqual(['upcoming', 'expired', 'summary']);
    expect(statementSectionsForStrategy('paired', summaryOnly.sections)).toEqual(['summary']);
    expect(expectedSectionStatements('paired', 'deadlines', owner)).toBe(1);
    expect(expectedSectionStatements('paired', 'summary', owner)).toBe(2);
    expect(expectedSectionStatements('paired', 'summary', restricted)).toBe(1);
    expect(expectedSectionStatements('sequential', 'upcoming', owner)).toBe(1);
    expect(expectedSectionStatements('sequential', 'expired', owner)).toBe(1);
    expect(expectedSectionStatements('sequential', 'summary', owner)).toBe(2);
  });

  it('fails the counts when paired execution reverts to two deadline reads', () => {
    const expected = expectedDashboardStatements('paired', owner);
    expect(expected).toBe(5);
    const reverted = statementCountStatus(expected, 6, 6);
    expect(reverted.probe_matches).toBe(false);
    expect(reverted.counts_match).toBe(false);
    const failures = statementAcceptanceFailures({
      owner: {
        verdicts: ['complete'],
        total: reverted,
        sections: {
          deadlines: statementCountStatus(1, 1, 1),
          summary: statementCountStatus(2, 2, 2),
        },
        sequential_reference: {
          upcoming: statementCountStatus(1, 1, 1),
          expired: statementCountStatus(1, 1, 1),
        },
      },
    });
    expect(failures).toEqual(['statements owner: expected 5 observed 6 probe 6']);
    expect(statementAcceptanceFailures({
      owner: {
        verdicts: ['complete'],
        total: statementCountStatus(5, 5, 5),
        sections: {
          deadlines: statementCountStatus(1, 1, 1),
          summary: statementCountStatus(2, 2, 2),
        },
      },
    })).toEqual([]);
  });

  it('counts fallback and recovery operations separately from primary deadline and summary reads', () => {
    expect(fallbackRecoveryOperations({
      dashboard_statement_timeout_setup: 1,
      dashboard_deadlines_pair: 1,
      dashboard_cash_projection_rows: 1,
      payments_summary_rows: 1,
    }, 'paired')).toEqual({ payments_summary_rows: 1 });
    expect(fallbackRecoveryOperations({ dashboard_deadlines_pair: 1, dashboard_upcoming: 1 }, 'paired')).toEqual({ dashboard_upcoming: 1 });
    expect(fallbackRecoveryOperations({ dashboard_deadlines_pair: 1, dashboard_upcoming: 1 }, 'sequential')).toEqual({});
    expect(fallbackRecoveryOperations({ paired_deadlines_fallback: 1, read_recovery: 1 }, 'paired')).toEqual({
      paired_deadlines_fallback: 1,
      read_recovery: 1,
    });
  });

  it('maps a paired deadline failure once to the deadlines section', () => {
    const timeout = Object.assign(new Error('Failed query: SELECT secret'), {
      cause: Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
    });
    expect(sectionFailure('dashboard_deadlines_pair', timeout, { rejected: false })).toEqual({
      section: 'deadlines',
      operation: 'dashboard_deadlines_pair',
      category: 'statement_timeout',
      sqlstate: '57014',
    });
  });
});

function entryDashboard(deliveries: readonly object[]): Pick<DashboardOverviewService, 'read'> {
  return {
    async read(_user, _organization, _requestUrl, _signal, start, write) {
      start();
      for (const delivered of deliveries) await write(delivered);
    },
  };
}

describe('dashboard entry delivery accounting', () => {
  const chooser = dashboardEntryActors.find((actor) => actor.expectedRoute === 'choose')!;

  it('accepts exactly one expected route with no workspace or widget delivery', async () => {
    const run = await runDashboardEntry(entryDashboard([{ route: 'choose' }]), chooser);
    expect(run.verdict).toBe('complete');
    expect(run.entryRoute).toBe('choose');
    expect(run.workspaceMs).toBeUndefined();
    expect(run.sectionMs).toEqual([]);
    expect(run.sections).toEqual([]);
    expect(run.startedMs).toEqual(expect.any(Number));
  });

  it('rejects an unexpected workspace delivery and records its timing', async () => {
    const run = await runDashboardEntry(entryDashboard([{ workspace: { id: 'workspace' } }]), chooser);
    expect(run.verdict).toBe('unexpected_failure');
    expect(run.entryRoute).toBeUndefined();
    expect(run.workspaceMs).toEqual(expect.any(Number));
    expect(run.sectionMs).toEqual([]);
    expect(run.sections).toEqual([]);
  });

  it('rejects duplicate route deliveries', async () => {
    const run = await runDashboardEntry(entryDashboard([{ route: 'choose' }, { route: 'choose' }]), chooser);
    expect(run.verdict).toBe('unexpected_failure');
    expect(run.entryRoute).toBe('choose');
    expect(run.sectionMs).toEqual([]);
    expect(run.sections).toEqual([]);
  });

  it('rejects unexpected widgets and mixed route-widget deliveries while recording them', async () => {
    const upcoming = { upcoming: { items: [], hasMore: false } };
    const expired = { expired: null };
    const summary = { summary: { sites: [] } };
    const widgets = await runDashboardEntry(entryDashboard([upcoming, expired, summary]), chooser);
    expect(widgets.verdict).toBe('unexpected_failure');
    expect(widgets.entryRoute).toBeUndefined();
    expect(widgets.sections).toEqual([upcoming, expired, summary]);
    expect(widgets.sectionMs).toEqual([expect.any(Number), expect.any(Number), expect.any(Number)]);

    const mixed = await runDashboardEntry(entryDashboard([{ route: 'choose', summary: { sites: [] } }]), chooser);
    expect(mixed.verdict).toBe('unexpected_failure');
    expect(mixed.entryRoute).toBe('choose');
    expect(mixed.sections).toEqual([{ route: 'choose', summary: { sites: [] } }]);
    expect(mixed.sectionMs).toEqual([expect.any(Number)]);
  });

  it('rejects direct-login observations with unexpected reports or degraded sections', () => {
    const base = {
      actor: 'direct_login_chooser',
      verdict: 'complete',
      workspace_delivery_ms: null,
      dashboard_entry_ms: 1,
      unexpected_reports: 0,
      section_failures: [],
      sections_degraded: [],
    };
    const failuresFor = (entry: object) => dashboardAcceptanceFailures(
      {
        cold: [],
        warm: {},
        authorization: {},
        entry: [entry],
        access: [],
        verification: [],
      } as unknown as Parameters<typeof dashboardAcceptanceFailures>[0],
      [],
      {} as Parameters<typeof dashboardAcceptanceFailures>[2],
      { warmRuns: 1, ladder: { levels: [], rounds: 1, workloads: [] }, statements: false },
    ).filter((failure) => failure.startsWith('direct login direct_login_chooser:'));

    expect(failuresFor(base)).toEqual([]);
    expect(failuresFor({ ...base, unexpected_reports: 1 })).toEqual([
      'direct login direct_login_chooser: 1 unexpected error reports',
    ]);
    expect(failuresFor({
      ...base,
      section_failures: [{ section: 'deadlines', operation: 'dashboard_deadlines_pair', category: 'unexpected' }],
    })).toEqual(['direct login direct_login_chooser: degraded section delivery']);
    expect(failuresFor({ ...base, sections_degraded: ['summary'] })).toEqual([
      'direct login direct_login_chooser: degraded section delivery',
    ]);
  });
});
