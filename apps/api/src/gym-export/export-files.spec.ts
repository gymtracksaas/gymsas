import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { historyPageSql } from '../gym-history/gym-history.service.js';
import { exportFiles } from './export-files.js';
import { HISTORY_FILE } from './history-file.js';
import { readMe } from './read-me.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const inventory = JSON.parse(readFileSync(new URL('../../../../scripts/db/gym-export.json', import.meta.url), 'utf8')) as {
  include: Record<string, string>;
  exclude: Record<string, string>;
};

const missing = {
  'app.gym_subscriptions': 'read through private.owner_gym_subscription',
  'app.site_closure_extension_days': 'the owner reads the total in prolongations.csv',
  'app.site_closure_extension_periods': 'the owner reads the new dates in periodes.csv',
  'private.gym_subscription_extensions': 'read through private.owner_gym_subscription_extensions',
  'private.gym_subscription_payments': 'read through private.owner_gym_subscription_payments',
  'private.gymtrack_plans': 'the subscription keeps its own copy of the plan',
};

describe('gym export files', () => {
  const dialect = new PgDialect();
  const text = (query: SQL) => dialect.sqlToQuery(query).sql.replaceAll('"', '');
  const fileStatements = exportFiles.map((file) => text(file.rows(organizationId))).join('\n');
  const reads = (statements: string) => (table: string) => new RegExp(`\\b${table.replace('.', '\\.')}\\b`).test(statements);

  it('reads every included table or says why not', () => {
    const isRead = reads(fileStatements + text(historyPageSql(organizationId, { limit: 1 })));
    expect(Object.keys(inventory.include).filter((table) => !isRead(table)).toSorted()).toEqual(Object.keys(missing).toSorted());
  });

  it('never reads an excluded table', () => {
    expect(Object.keys(inventory.exclude).filter(reads(fileStatements))).toEqual([]);
  });

  it('limits every file to one gym and gives it one name', () => {
    for (const file of exportFiles) {
      expect(dialect.sqlToQuery(file.rows(organizationId)).params, file.name).toContain(organizationId);
    }
    const names = [...exportFiles.map((file) => file.name), HISTORY_FILE];
    expect(new Set(names).size).toBe(names.length);
  });

  it('describes every file and says that photos are not included', () => {
    const guide = readMe('Atlas', new Date('2026-12-29T10:20:30Z'), false);
    for (const name of [...exportFiles.map((file) => file.name), HISTORY_FILE]) expect(guide).toContain(name.replace('.csv', ''));
    expect(guide).toContain('Les photos ne sont pas incluses');
    expect(guide).not.toContain('suspendue');
    expect(readMe('Atlas', new Date(), true)).toContain('Votre salle est suspendue');
  });
});
