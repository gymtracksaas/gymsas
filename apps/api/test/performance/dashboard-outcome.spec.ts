import { describe, expect, it } from 'vitest';

import { CredentialGateReadException, credentialStatusUnavailable } from '../../src/auth/credential-gate.service.js';
import { CustomerDomainError } from '../../src/customer-domain/errors/customer-domain.error.js';
import {
  classifyDatabaseCause,
  classifyFailure,
  evaluateRun,
  uuidsIn,
  type Expectation,
  type FailureRecord,
} from './dashboard-outcome.js';

const denied: Expectation = { kind: 'denied' };
const permitted: Expectation = { kind: 'permitted', sections: ['upcoming', 'expired', 'summary'] };
const queued = { rejected: true };
const admitted = { rejected: false };

function databaseError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

function outcome(expectation: Expectation, error: unknown, sections: object[] = [], rawCause?: FailureRecord) {
  return evaluateRun(expectation, { failure: error === undefined ? undefined : classifyFailure(error, admitted, rawCause), sections });
}

describe('dashboard benchmark outcomes', () => {
  it('accepts only the exact organization denial for a foreign organization', () => {
    const exact = new CustomerDomainError('FORBIDDEN', 'organization_denied');
    expect(classifyFailure(exact, admitted)).toEqual({
      category: 'organization_denied', status: 403, code: 'FORBIDDEN', authFailure: 'organization_denied',
    });
    expect(outcome(denied, exact)).toBe('expected_denial');
  });

  it.each([
    ['a statement timeout', databaseError('57014', 'canceling statement due to statement timeout')],
    ['a lock timeout', databaseError('55P03', 'canceling statement due to lock timeout')],
    ['a connection timeout', databaseError('CONNECT_TIMEOUT', 'connect timeout')],
    ['a generic application error', new Error('boom')],
    ['a non-error throw', 'denied'],
    ['a cancellation', Object.assign(new Error('aborted'), { name: 'AbortError' })],
  ])('never passes %s as an authorization denial', (_name, error) => {
    expect(outcome(denied, error)).toBe('unexpected_failure');
  });

  it('never passes a credential gate unavailability as an authorization denial', () => {
    const unavailable = credentialStatusUnavailable();
    expect(classifyFailure(unavailable, admitted)).toMatchObject({ category: 'credential_unavailable', status: 503 });
    expect(outcome(denied, unavailable)).toBe('unexpected_failure');
  });

  it('keeps the underlying cause of a credential gate unavailability', () => {
    const rawCause = classifyDatabaseCause(databaseError('ETIMEDOUT', 'Read acquisition deadline exceeded'), queued);
    expect(rawCause).toEqual({ category: 'admission_deadline', code: 'ETIMEDOUT' });
    expect(classifyFailure(credentialStatusUnavailable(), queued, rawCause)).toEqual({
      category: 'credential_unavailable', status: 503, code: 'CREDENTIAL_STATUS_UNAVAILABLE', cause: 'admission_deadline',
    });
    expect(classifyDatabaseCause(databaseError('ETIMEDOUT', 'late'), admitted)?.category).toBe('acquisition_deadline');
  });

  it('rejects another forbidden reason or error code', () => {
    const wrongReason = new CustomerDomainError('FORBIDDEN', 'permission_denied');
    expect(classifyFailure(wrongReason, admitted).category).toBe('forbidden_other');
    expect(outcome(denied, wrongReason)).toBe('unexpected_failure');
    expect(outcome(denied, new CustomerDomainError('CASH_CODE_INVALID', 'organization_denied'))).toBe('unexpected_failure');
    expect(outcome(denied, new CustomerDomainError('NOT_FOUND'))).toBe('unexpected_failure');
    expect(outcome(denied, new CredentialGateReadException({ statusCode: 403, code: 'CREDENTIAL_REVOKED' }, 403))).toBe('unexpected_failure');
  });

  it('rejects a successful response for a foreign organization', () => {
    expect(outcome(denied, undefined)).toBe('unexpected_success');
    expect(outcome(denied, undefined, [{ summary: { sites: [] } }])).toBe('data_exposed');
  });

  it('rejects a denial that still delivered data', () => {
    const exact = new CustomerDomainError('FORBIDDEN', 'organization_denied');
    expect(outcome(denied, exact, [{ upcoming: { items: [] } }])).toBe('data_exposed');
  });

  it('completes a permitted actor only with every expected non-null section in order', () => {
    const sections = [{ upcoming: { items: [] } }, { expired: { items: [] } }, { summary: { sites: [] } }];
    expect(outcome(permitted, undefined, sections)).toBe('complete');
    expect(outcome(permitted, undefined, sections.slice(0, 2))).toBe('partial');
    expect(outcome(permitted, undefined, [sections[1], sections[0], sections[2]])).toBe('partial');
    expect(outcome(permitted, undefined, [sections[0], sections[1], { summary: null }])).toBe('partial');
    expect(outcome(permitted, new Error('boom'), sections)).toBe('unexpected_failure');
    expect(outcome({ kind: 'permitted', sections: ['upcoming', 'expired'] }, undefined, [...sections.slice(0, 2), sections[2]])).toBe('partial');
  });

  it('classifies failures without exposing messages', () => {
    const record = classifyFailure(databaseError('57014', 'canceling statement for secret-value'), admitted);
    expect(JSON.stringify(record)).not.toContain('secret-value');
    expect(record).toEqual({ category: 'statement_timeout', sqlstate: '57014' });
  });

  it('finds every distinct identifier in a response', () => {
    const first = '00000000-0000-4000-8000-000000000001';
    const second = '00000000-0000-4000-8000-000000000002';
    expect(uuidsIn([{ a: first.toUpperCase(), b: [{ c: second }, { d: first }] }])).toEqual([first, second]);
  });
});
