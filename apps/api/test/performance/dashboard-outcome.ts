import { CredentialGateReadException } from '../../src/auth/credential-gate.service.js';
import { CustomerDomainError } from '../../src/customer-domain/errors/customer-domain.error.js';

export type SectionKey = 'upcoming' | 'expired' | 'overdue' | 'summary';

export type FailureCategory =
  | 'organization_denied'
  | 'forbidden_other'
  | 'credential_denied'
  | 'credential_unavailable'
  | 'admission_deadline'
  | 'acquisition_deadline'
  | 'connect_timeout'
  | 'statement_timeout'
  | 'lock_timeout'
  | 'lock_unavailable'
  | 'user_cancellation'
  | 'unknown_database_failure'
  | 'cancelled'
  | 'unexpected';

export type FailureRecord = {
  category: FailureCategory;
  status?: number;
  code?: string;
  sqlstate?: string;
  authFailure?: string;
  cause?: FailureCategory;
};

export type Expectation =
  | { kind: 'permitted'; sections: readonly SectionKey[] }
  | { kind: 'denied' };

export type Verdict =
  | 'complete'
  | 'expected_denial'
  | 'partial'
  | 'unexpected_failure'
  | 'unexpected_success'
  | 'data_exposed';

export type Admission = { rejected: boolean };

function chain(error: unknown): Error[] {
  const found: Error[] = [];
  let current: unknown = error;
  for (let depth = 0; depth < 8 && current instanceof Error; depth += 1) {
    found.push(current);
    current = current.cause;
  }
  return found;
}

function codeOf(error: Error): string | undefined {
  const code: unknown = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : undefined;
}

const sqlstatePattern = /^[0-9A-Z]{5}$/;

function classifySqlstate(code: string, message: string): FailureCategory {
  if (code === '57014') {
    if (message === 'canceling statement due to statement timeout') return 'statement_timeout';
    if (message === 'canceling statement due to user request') return 'user_cancellation';
    return 'unknown_database_failure';
  }
  if (code === '55P03') {
    if (message === 'canceling statement due to lock timeout') return 'lock_timeout';
    if (message.startsWith('could not obtain lock on ')) return 'lock_unavailable';
    return 'unknown_database_failure';
  }
  return 'unknown_database_failure';
}

export function classifyDatabaseCause(error: unknown, admission: Admission): FailureRecord | undefined {
  let ambiguous: FailureRecord | undefined;
  for (const link of chain(error)) {
    const code = codeOf(link);
    if (code === undefined) {
      if (link.message === 'timeout exceeded when trying to connect') return { category: 'connect_timeout' };
      continue;
    }
    if (code === 'CONNECT_TIMEOUT') return { category: 'connect_timeout', code };
    if (code === 'ETIMEDOUT') return { category: admission.rejected ? 'admission_deadline' : 'acquisition_deadline', code };
    if (sqlstatePattern.test(code)) {
      const category = classifySqlstate(code, link.message);
      if (category !== 'unknown_database_failure') return { category, sqlstate: code };
      ambiguous ??= { category, sqlstate: code };
    }
  }
  return ambiguous;
}

export function classifyFailure(error: unknown, admission: Admission, rawCause?: FailureRecord): FailureRecord {
  if (error instanceof CustomerDomainError) {
    const status = error.getStatus();
    const response = error.getResponse();
    const code = typeof response === 'object' && 'code' in response && typeof response.code === 'string' ? response.code : undefined;
    const authFailure = error.authFailure;
    const denied = status === 403 && code === 'FORBIDDEN' && authFailure === 'organization_denied';
    return {
      category: denied ? 'organization_denied' : status === 403 ? 'forbidden_other' : 'unexpected',
      status,
      ...(code ? { code } : {}),
      ...(authFailure ? { authFailure } : {}),
    };
  }
  if (error instanceof CredentialGateReadException) {
    const status = error.getStatus();
    const response = error.getResponse();
    const code = typeof response === 'object' && 'code' in response && typeof response.code === 'string' ? response.code : undefined;
    return {
      category: status === 503 ? 'credential_unavailable' : 'credential_denied',
      status,
      ...(code ? { code } : {}),
      ...(rawCause ? { cause: rawCause.category, ...(rawCause.sqlstate ? { sqlstate: rawCause.sqlstate } : {}) } : {}),
    };
  }
  const database = classifyDatabaseCause(error, admission);
  if (database) return database;
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) return { category: 'cancelled' };
  return { category: 'unexpected' };
}

export type FailureSection = SectionKey | 'transaction' | 'deadlines';

export type SectionFailure = {
  section: FailureSection;
  operation: string;
  category: FailureCategory;
  sqlstate?: string;
  code?: string;
};

export type SectionRecovery = SectionFailure & { recovered_by: string[] };

export function resolvePairedFailure(
  failure: SectionFailure,
  fallbackOperations: readonly string[],
  expectedSections: readonly SectionKey[],
  sections: readonly object[],
): SectionRecovery | undefined {
  if (failure.operation !== 'dashboard_deadlines_pair') return undefined;
  const expectedDeadlines = (['upcoming', 'expired'] as const).filter((section) => expectedSections.includes(section));
  if (expectedDeadlines.length === 0) return undefined;
  const recoveredBy = expectedDeadlines.map((section) => section === 'upcoming' ? 'dashboard_upcoming' : 'dashboard_expired');
  if (!recoveredBy.every((operation) => fallbackOperations.includes(operation))) return undefined;
  const account = accountSections(expectedDeadlines, sections);
  if (!expectedDeadlines.every((section) => account.populated.includes(section))) return undefined;
  return { ...failure, recovered_by: recoveredBy };
}

const sectionOfOperation: Record<string, FailureSection> = {
  dashboard_upcoming: 'upcoming',
  dashboard_expired: 'expired',
  dashboard_overdue: 'overdue',
  dashboard_expired_overdue: 'deadlines',
  dashboard_deadlines_pair: 'deadlines',
  dashboard_cash_summary: 'summary',
  identity_read: 'transaction',
};

export function sectionFailure(operation: string, error: unknown, admission: Admission): SectionFailure | undefined {
  const section = sectionOfOperation[operation];
  if (section === undefined) return undefined;
  const cause = classifyDatabaseCause(error, admission);
  if (cause) return { section, operation, category: cause.category, ...(cause.sqlstate ? { sqlstate: cause.sqlstate } : {}), ...(cause.code ? { code: cause.code } : {}) };
  if (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError')) return { section, operation, category: 'cancelled' };
  return section === 'transaction' ? undefined : { section, operation, category: 'unexpected' };
}

export type SectionAccount = {
  emitted: SectionKey[];
  populated: SectionKey[];
  degraded: SectionKey[];
  missing: SectionKey[];
};

export function accountSections(expected: readonly SectionKey[], delivered: readonly object[]): SectionAccount {
  const emitted: SectionKey[] = [];
  const populated: SectionKey[] = [];
  const degraded: SectionKey[] = [];
  for (const section of delivered) {
    for (const [key, value] of Object.entries(section)) {
      if (!expected.includes(key as SectionKey)) continue;
      emitted.push(key as SectionKey);
      if (value === null || value === undefined) degraded.push(key as SectionKey);
      else populated.push(key as SectionKey);
    }
  }
  return { emitted, populated, degraded, missing: expected.filter((key) => !emitted.includes(key)) };
}

export type Observed = {
  failure: FailureRecord | undefined;
  sections: readonly object[];
  sectionFailures?: readonly SectionFailure[];
};

export function evaluateRun(expectation: Expectation, run: Observed): Verdict {
  if (expectation.kind === 'denied') {
    if (!run.failure) return run.sections.length > 0 ? 'data_exposed' : 'unexpected_success';
    if (run.sections.length > 0) return 'data_exposed';
    return run.failure.category === 'organization_denied' && run.failure.status === 403 && run.failure.code === 'FORBIDDEN'
      ? 'expected_denial'
      : 'unexpected_failure';
  }
  if (run.failure) return 'unexpected_failure';
  const keys = run.sections.flatMap((section) => Object.keys(section));
  const exact = keys.length === expectation.sections.length && keys.every((key, index) => key === expectation.sections[index]);
  const account = accountSections(expectation.sections, run.sections);
  const clean = account.degraded.length === 0 && (run.sectionFailures?.length ?? 0) === 0;
  return exact && clean && account.populated.length === expectation.sections.length ? 'complete' : 'partial';
}

export function isAcceptable(verdict: Verdict): boolean {
  return verdict === 'complete' || verdict === 'expected_denial';
}

const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function uuidsIn(value: unknown): string[] {
  return [...new Set(JSON.stringify(value).match(uuidPattern)?.map((uuid) => uuid.toLowerCase()) ?? [])];
}
