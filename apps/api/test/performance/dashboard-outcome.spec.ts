import { describe, expect, it } from 'vitest';

import { CredentialGateReadException, credentialStatusUnavailable } from '../../src/auth/credential-gate.service.js';
import { CustomerDomainError } from '../../src/customer-domain/errors/customer-domain.error.js';
import {
  accountSections,
  classifyDatabaseCause,
  classifyFailure,
  evaluateRun,
  resolvePairedFailure,
  sectionFailure,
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
    expect(record).toEqual({ category: 'unknown_database_failure', sqlstate: '57014' });
    const wrapped = Object.assign(new Error('Failed query: SELECT secret FROM payments'), {
      cause: databaseError('57014', 'canceling statement due to statement timeout'),
    });
    expect(JSON.stringify(classifyFailure(wrapped, admitted))).not.toContain('secret');
    expect(classifyFailure(wrapped, admitted)).toEqual({ category: 'statement_timeout', sqlstate: '57014' });
  });

  it('finds every distinct identifier in a response', () => {
    const first = '00000000-0000-4000-8000-000000000001';
    const second = '00000000-0000-4000-8000-000000000002';
    expect(uuidsIn([{ a: first.toUpperCase(), b: [{ c: second }, { d: first }] }])).toEqual([first, second]);
  });

  it.each([
    ['57014', 'canceling statement due to statement timeout', 'statement_timeout'],
    ['57014', 'canceling statement due to user request', 'user_cancellation'],
    ['57014', 'canceling statement due to something else', 'unknown_database_failure'],
    ['55P03', 'canceling statement due to lock timeout', 'lock_timeout'],
    ['55P03', 'could not obtain lock on row in relation "probe"', 'lock_unavailable'],
    ['55P03', 'unrecognised lock text', 'unknown_database_failure'],
    ['40001', 'could not serialize access', 'unknown_database_failure'],
  ])('never infers a cause from %s alone: %s is %s', (code, message, category) => {
    expect(classifyDatabaseCause(databaseError(code, message), admitted)?.category).toBe(category);
  });

  it('classifies connection timeouts by code or the pool message', () => {
    expect(classifyDatabaseCause(databaseError('CONNECT_TIMEOUT', 'x'), admitted)?.category).toBe('connect_timeout');
    expect(classifyDatabaseCause(new Error('timeout exceeded when trying to connect'), admitted)).toEqual({ category: 'connect_timeout' });
    expect(classifyDatabaseCause(new Error('boom'), admitted)).toBeUndefined();
  });

  it('attributes a database failure to the section operation that raised it', () => {
    const timeout = Object.assign(new Error('Failed query: SELECT 1'), { cause: databaseError('57014', 'canceling statement due to statement timeout') });
    expect(sectionFailure('dashboard_upcoming', timeout, admitted)).toEqual({
      section: 'upcoming', operation: 'dashboard_upcoming', category: 'statement_timeout', sqlstate: '57014',
    });
    expect(sectionFailure('dashboard_cash_summary', databaseError('55P03', 'canceling statement due to lock timeout'), admitted)?.category).toBe('lock_timeout');
    expect(sectionFailure('dashboard_expired', new Error('boom'), admitted)).toEqual({ section: 'expired', operation: 'dashboard_expired', category: 'unexpected' });
    expect(sectionFailure('dashboard_overdue', new Error('boom'), admitted)).toEqual({ section: 'overdue', operation: 'dashboard_overdue', category: 'unexpected' });
    expect(sectionFailure('dashboard_expired_overdue', new Error('boom'), admitted)).toEqual({ section: 'deadlines', operation: 'dashboard_expired_overdue', category: 'unexpected' });
    expect(sectionFailure('identity_read', databaseError('ETIMEDOUT', 'x'), queued)?.category).toBe('admission_deadline');
    expect(sectionFailure('identity_read', new CustomerDomainError('FORBIDDEN', 'organization_denied'), admitted)).toBeUndefined();
    expect(sectionFailure('register_and_collect', timeout, admitted)).toBeUndefined();
    expect(JSON.stringify(sectionFailure('dashboard_upcoming', timeout, admitted))).not.toContain('SELECT');
  });

  it('separates emitted, populated and degraded sections', () => {
    const expected = ['upcoming', 'expired', 'summary'] as const;
    expect(accountSections(expected, [{ upcoming: { items: [] } }, { expired: null }, { summary: { sites: [] } }])).toEqual({
      emitted: ['upcoming', 'expired', 'summary'], populated: ['upcoming', 'summary'], degraded: ['expired'], missing: [],
    });
    expect(accountSections(expected, [{ upcoming: { items: [] } }]).missing).toEqual(['expired', 'summary']);
    expect(accountSections(['summary'], [{ summary: undefined }]).populated).toEqual([]);
  });

  it.each([
    ['upcoming', [{ upcoming: null }, { expired: { items: [] } }, { summary: { sites: [] } }], 'dashboard_upcoming'],
    ['expired', [{ upcoming: { items: [] } }, { expired: null }, { summary: { sites: [] } }], 'dashboard_expired'],
    ['summary', [{ upcoming: { items: [] } }, { expired: { items: [] } }, { summary: null }], 'dashboard_cash_summary'],
  ])('rejects a degraded %s section even though the response completed', (section, sections, operation) => {
    const failure = sectionFailure(operation, databaseError('57014', 'canceling statement due to statement timeout'), admitted);
    expect(failure?.section).toBe(section);
    expect(evaluateRun(permitted, { failure: undefined, sections, sectionFailures: failure ? [failure] : [] })).toBe('partial');
  });

  it('keeps several degraded sections and never lets a populated section hide a failure', () => {
    const failures = [
      sectionFailure('dashboard_upcoming', databaseError('57014', 'canceling statement due to statement timeout'), admitted),
      sectionFailure('dashboard_expired', databaseError('55P03', 'canceling statement due to lock timeout'), admitted),
    ].flatMap((failure) => (failure ? [failure] : []));
    expect(failures.map((failure) => failure.category)).toEqual(['statement_timeout', 'lock_timeout']);
    const populated = [{ upcoming: { items: [] } }, { expired: { items: [] } }, { summary: { sites: [] } }];
    expect(evaluateRun(permitted, { failure: undefined, sections: populated, sectionFailures: failures })).toBe('partial');
    expect(evaluateRun(permitted, { failure: undefined, sections: populated, sectionFailures: [] })).toBe('complete');
  });

  it('separates a recovered paired failure from an unrecovered degradation', () => {
    const pairFailure = sectionFailure('dashboard_deadlines_pair', databaseError('22012', 'division by zero'), admitted);
    expect(pairFailure).toEqual({
      section: 'deadlines', operation: 'dashboard_deadlines_pair', category: 'unknown_database_failure', sqlstate: '22012',
    });
    const populated = [{ upcoming: { items: [] } }, { expired: { items: [] } }, { summary: { sites: [] } }];
    const recovered = resolvePairedFailure(pairFailure!, ['dashboard_upcoming', 'dashboard_expired'], permitted.sections, populated);
    expect(recovered).toEqual({ ...pairFailure, recovered_by: ['dashboard_upcoming', 'dashboard_expired'] });
    expect(evaluateRun(permitted, { failure: undefined, sections: populated, sectionFailures: [] })).toBe('complete');
    expect(evaluateRun(permitted, { failure: undefined, sections: populated, sectionFailures: [pairFailure!] })).toBe('partial');
    const timeout = sectionFailure('dashboard_deadlines_pair', databaseError('57014', 'canceling statement due to statement timeout'), admitted);
    const degraded = [{ upcoming: null }, { expired: null }, { summary: { sites: [] } }];
    expect(resolvePairedFailure(timeout!, [], permitted.sections, degraded)).toBeUndefined();
    expect(evaluateRun(permitted, { failure: undefined, sections: degraded, sectionFailures: [timeout!] })).toBe('partial');
    expect(resolvePairedFailure(pairFailure!, ['dashboard_upcoming'], permitted.sections, populated)).toBeUndefined();
    expect(resolvePairedFailure(pairFailure!, ['dashboard_upcoming', 'dashboard_expired'], permitted.sections, [{ upcoming: { items: [] } }, { expired: null }, { summary: { sites: [] } }])).toBeUndefined();
  });
});
