import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { describe, expect, it, vi } from 'vitest';

import type { DatabaseTransaction } from '../database/database.service.js';
import { recordAuditEvent, type AdminAuditInput } from './admin-audit.service.js';
import { historyChanges } from './history-changes.js';

const dialect = new PgDialect();
const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const memberId = '11111111-1111-4111-8111-111111111111';
const event: AdminAuditInput = {
  actorAuthUserId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  eventType: 'member.updated',
  organizationId,
  resourceType: 'member',
  resourceId: memberId,
};

function recorder() {
  const values = vi.fn(async () => undefined);
  const insert = vi.fn(() => ({ values }));
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const execute = vi.fn(async (statement: SQL) => {
    queries.push(dialect.sqlToQuery(statement));
    return [];
  });
  return { tx: { insert, execute } as unknown as DatabaseTransaction, values, execute, queries };
}

describe('gym history recording', () => {
  it('keeps a line without a category on the private insert', async () => {
    const { tx, values, execute } = recorder();
    await recordAuditEvent(tx, event);
    expect(execute).not.toHaveBeenCalled();
    expect(values).toHaveBeenCalledWith({
      actorAuthUserId: event.actorAuthUserId,
      eventType: event.eventType,
      organizationId,
      resourceType: 'member',
      resourceId: memberId,
      metadata: {},
    });
  });

  it('writes personal values beside the line in one statement and never in its metadata', async () => {
    const { tx, queries } = recorder();
    const personal = { phone: { from: '+212600000001', to: '+212600000002' } };
    await recordAuditEvent(tx, {
      ...event,
      metadata: { changes: { status: { from: 'active', to: 'inactive' } } },
      history: { category: 'member', siteId, memberId, personal },
    });
    expect(queries).toHaveLength(1);
    const [{ sql, params }] = queries as [{ sql: string; params: unknown[] }];
    expect(sql).toContain('INSERT INTO private.audit_events');
    expect(sql).toContain('INSERT INTO private.audit_event_personal_values');
    expect(params).toContain(JSON.stringify({
      changes: { status: { from: 'active', to: 'inactive' } }, fields: ['phone'],
    }));
    expect(params.filter((param) => typeof param === 'string' && param.includes('+212'))).toEqual([
      JSON.stringify(personal),
    ]);
  });

  it('writes a single insert when there is no personal value', async () => {
    const { tx, queries } = recorder();
    await recordAuditEvent(tx, { ...event, history: { category: 'member', memberId, personal: {} } });
    expect(queries).toHaveLength(1);
    expect(queries[0]?.sql).not.toContain('audit_event_personal_values');
    expect(queries[0]?.params).toContain('{}');
  });

  it('refuses a history line without its gym', async () => {
    const { tx, execute } = recorder();
    await expect(recordAuditEvent(tx, {
      ...event, organizationId: null, history: { category: 'member' },
    })).rejects.toThrow('organization');
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('history changes', () => {
  it('keeps only changed fields as text', () => {
    expect(historyChanges(
      { name: 'Mensuel', durationMonths: 1, description: null, isActive: true },
      { name: 'Mensuel', durationMonths: 3, description: null, isActive: false },
    )).toEqual({
      durationMonths: { from: '1', to: '3' },
      isActive: { from: 'true', to: 'false' },
    });
  });

  it('starts a creation from nothing and skips empty values', () => {
    expect(historyChanges(null, { name: 'Mensuel', description: null })).toEqual({
      name: { from: null, to: 'Mensuel' },
    });
  });
});
