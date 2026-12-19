import { describe, expect, it } from 'vitest';

import { describeStatements } from './dashboard-scenarios.js';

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
    expect(described.statements.map((statement) => statement.label)).toEqual([
      "SET LOCAL statement_timeout = '5000ms'",
      "SET LOCAL statement_timeout = '2000ms'",
      'SHOW statement_timeout',
      'SELECT 1',
    ]);
    expect(described.statements.map((statement) => statement.calls_per_run)).toEqual([0.5, 1, 0.5, 1.5]);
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
});
