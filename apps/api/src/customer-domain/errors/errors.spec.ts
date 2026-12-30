import { describe, expect, it, vi } from 'vitest';
import { UnauthorizedException, type ArgumentsHost } from '@nestjs/common';
import {
  CustomerDomainError,
  customerErrorDefinitions,
} from './customer-domain.error.js';
import {
  CustomerDomainExceptionFilter,
} from './customer-domain.filter.js';
import {
  classifyCustomerDatabaseError,
  translateCustomerDatabaseError,
} from './database-errors.js';
import { credentialGateReadDenial, credentialStatusUnavailable } from '../../auth/credential-gate.service.js';
import { ReadBudgetExhausted, ReadDeadlineExceeded } from '../../database/read-budget.js';

describe('safe domain errors and cache', () => {
  it('masks a credential gate denial with the generic code for its status', () => {
    const denial = credentialGateReadDenial({ kind: 'deny', status: 403, code: 'PASSWORD_CHANGE_REQUIRED' });
    expect(translateCustomerDatabaseError(denial).getResponse()).toMatchObject({ code: 'FORBIDDEN' });
    expect(translateCustomerDatabaseError(credentialStatusUnavailable()).getStatus()).toBe(503);
  });

  it.each(Object.keys(customerErrorDefinitions))(
    'has standard shape for %s',
    (code) => {
      const key = Object.keys(customerErrorDefinitions).find(
        (entry): entry is keyof typeof customerErrorDefinitions =>
          entry === code,
      );
      if (key === undefined) throw new Error('Missing test definition');
      const error = new CustomerDomainError(key);
      expect(error.getResponse()).toEqual({
        statusCode: customerErrorDefinitions[key][0],
        error: customerErrorDefinitions[key][1],
        code,
        message: customerErrorDefinitions[key][2],
      });
    },
  );
  it.each([
    ['23505', 'BUSINESS_CONFLICT'],
    ['23503', 'BUSINESS_CONFLICT'],
    ['42501', 'FORBIDDEN'],
    ['08006', 'SERVICE_UNAVAILABLE'],
    ['EMAXCONNSESSION', 'SERVICE_UNAVAILABLE'],
    ['unknown', 'INTERNAL_ERROR'],
  ])('translates %s without exposing diagnostics', (code, expected) => {
    const result = translateCustomerDatabaseError({
      cause: { code, message: 'secret SQL constraint credentials' },
    }).getResponse();
    expect(result).toMatchObject({ code: expected });
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  describe('deliberate SQLSTATE classification', () => {
    // Expected integrity failures are bounded business persistence conflicts.
    it.each(['23503', '23505'])(
      'maps expected integrity failure %s to a business conflict',
      (code) => {
        expect(classifyCustomerDatabaseError({ code })).toBe('business-conflict');
        expect(
          translateCustomerDatabaseError({ code }).getResponse(),
        ).toMatchObject({ statusCode: 409, code: 'BUSINESS_CONFLICT' });
      },
    );
    // A check violation mirrors a field the API already prevalidates, so it is
    // a drift signal rather than a caller error and must not be reported as a
    // conflict.
    it.each([
      ['memberships_customer_fkey', 'constraint_name'],
      ['membership_periods_membership_fkey', 'constraint_name'],
      ['member_reminders_customer_fkey', 'constraint'],
      ['site_closure_extensions_membership_fkey', 'constraint_name'],
    ] as const)('maps a stale customer or membership foreign key %s to not found', (name, field) => {
      const result = translateCustomerDatabaseError({
        cause: { code: '23503', [field]: name, message: 'constraint detail' },
      }).getResponse();
      expect(result).toMatchObject({ statusCode: 404, code: 'NOT_FOUND' });
      expect(JSON.stringify(result)).not.toContain(name);
    });
    it.each(['memberships_plan_fkey', 'member_import_rows_draft_fkey'])(
      'keeps unrelated foreign key %s as a business conflict',
      (constraint_name) => {
        expect(translateCustomerDatabaseError({
          cause: { code: '23503', constraint_name },
        }).getResponse()).toMatchObject({ statusCode: 409, code: 'BUSINESS_CONFLICT' });
      },
    );
    it.each(['23514', '23502', '22001'])(
      'maps prevalidated-condition failure %s to an internal error',
      (code) => {
        expect(classifyCustomerDatabaseError({ code })).toBe('internal');
        expect(
          translateCustomerDatabaseError({ code }).getResponse(),
        ).toMatchObject({ statusCode: 500, code: 'INTERNAL_ERROR' });
      },
    );
    // Serialization failure and deadlock are transient concurrency outcomes,
    // never business conflicts.
    it.each(['40001', '40P01', '55P03'])(
      'maps transient concurrency failure %s to service unavailable, not a conflict',
      (code) => {
        expect(classifyCustomerDatabaseError({ code })).toBe('transient');
        const response = translateCustomerDatabaseError({ code }).getResponse();
        expect(response).toMatchObject({
          statusCode: 503,
          code: 'SERVICE_UNAVAILABLE',
        });
        expect(response).not.toMatchObject({ code: 'BUSINESS_CONFLICT' });
      },
    );
    it.each(['08006', '08001', '08003', '08004', '08000', '08P01'])(
      'maps SQLSTATE class 08 code %s to service unavailable',
      (code) => {
        expect(classifyCustomerDatabaseError({ code })).toBe('transient');
      },
    );
    it.each([
      '53300',
      '57P01',
      '57P02',
      '57P03',
      'ECONNREFUSED',
      'CONNECT_TIMEOUT',
      'ETIMEDOUT',
      'EMAXCONNSESSION',
      'EPIPE',
      'ECONNRESET',
      'ENOTFOUND',
    ])('maps recognized pool or connectivity failure %s to service unavailable', (code) => {
      expect(classifyCustomerDatabaseError({ code })).toBe('transient');
    });
    it('maps statement and read-budget timeouts to service unavailable but keeps a user cancellation internal', () => {
      const timeout = new Error('Failed query', {
        cause: Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
      });
      const cancelled = new Error('Failed query', {
        cause: Object.assign(new Error('canceling statement due to user request'), { code: '57014' }),
      });
      expect(classifyCustomerDatabaseError(timeout)).toBe('transient');
      expect(translateCustomerDatabaseError(timeout).getResponse()).toMatchObject({ statusCode: 503, code: 'SERVICE_UNAVAILABLE' });
      expect(classifyCustomerDatabaseError(cancelled)).toBe('internal');
      expect(classifyCustomerDatabaseError({ code: '57014' })).toBe('internal');
      expect(classifyCustomerDatabaseError(new ReadBudgetExhausted())).toBe('transient');
      expect(classifyCustomerDatabaseError(new ReadDeadlineExceeded())).toBe('transient');
    });
    it('keeps an RLS or grant denial forbidden', () => {
      expect(classifyCustomerDatabaseError({ code: '42501' })).toBe('forbidden');
      expect(
        translateCustomerDatabaseError({ code: '42501' }).getResponse(),
      ).toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
    });
    it.each(['XX000', '0A000', '22003', '54000', '53200', 'nonsense', ''])(
      'maps unrecognized failure %j to an internal error',
      (code) => {
        expect(classifyCustomerDatabaseError({ code })).toBe('internal');
      },
    );
    it('never classifies a non-string code as transient', () => {
      expect(classifyCustomerDatabaseError({ code: 40001 })).toBe('internal');
      expect(classifyCustomerDatabaseError({ code: null })).toBe('internal');
      expect(classifyCustomerDatabaseError({})).toBe('internal');
      expect(classifyCustomerDatabaseError(undefined)).toBe('internal');
    });
    it('reads codes through nested causes like Drizzle and postgres.js', () => {
      expect(
        classifyCustomerDatabaseError({ cause: { cause: { code: '40P01' } } }),
      ).toBe('transient');
      expect(
        classifyCustomerDatabaseError({
          cause: { errors: [{ code: '23505' }] },
        }),
      ).toBe('business-conflict');
    });
    it('visits causes before aggregate siblings and traverses breadth first', () => {
      const sibling = { code: '42501' };
      expect(classifyCustomerDatabaseError({
        cause: { code: '40P01' },
        errors: [sibling],
      })).toBe('transient');
      expect(classifyCustomerDatabaseError({
        cause: { cause: { code: '40P01' } },
        errors: [sibling, { code: '23505' }],
      })).toBe('forbidden');
    });

    it('skips invalid values and follows aggregate errors through cycles', () => {
      const cyclic = new AggregateError([null, 1, { code: false }, { errors: '42501' }]);
      const errors: unknown[] = cyclic.errors;
      errors.push(cyclic, new AggregateError([{ cause: { code: '23505' } }]));

      expect(classifyCustomerDatabaseError(cyclic)).toBe('business-conflict');
    });
    it('leaks no SQL, table, constraint or credential text', () => {
      const sensitive =
        'duplicate key value violates unique constraint "customers_org_site_id_key" ' +
        'on relation app.customers; INSERT INTO app.customers ... password=hunter2';
      for (const code of ['23505', '23503', '23514', '40001', '42501', '08006']) {
        const body = JSON.stringify(
          translateCustomerDatabaseError({ code, message: sensitive }).getResponse(),
        );
        for (const fragment of [
          'customers',
          'app.',
          'constraint',
          'password',
          'hunter2',
          'INSERT',
          'SELECT',
          'SQLSTATE',
          code,
        ]) {
          expect(body).not.toContain(fragment);
        }
      }
    });
  });

  it('handles cyclic causes and preserves domain errors', () => {
    const cyclic: { cause?: unknown } = {};
    cyclic.cause = cyclic;
    expect(translateCustomerDatabaseError(cyclic).getStatus()).toBe(500);
    const error = new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
    expect(translateCustomerDatabaseError(error)).toBe(error);
  });
  it.each([
    new UnauthorizedException('private detail'),
    new Error('secret SQL'),
    new CustomerDomainError('FORBIDDEN'),
  ])('sets no-store on every error', (error) => {
    const response = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const host = {
      switchToHttp: () => ({ getResponse: () => response }),
    } as unknown as ArgumentsHost;
    new CustomerDomainExceptionFilter().catch(error, host);
    expect(response.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(JSON.stringify(response.json.mock.calls)).not.toMatch(
      /private detail|secret SQL/,
    );
  });
});
