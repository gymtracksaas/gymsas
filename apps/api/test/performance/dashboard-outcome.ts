import { CredentialGateReadException } from '../../src/auth/credential-gate.service.js';
import { CustomerDomainError } from '../../src/customer-domain/errors/customer-domain.error.js';

export type SectionKey = 'upcoming' | 'expired' | 'summary';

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

export function classifyDatabaseCause(error: unknown, admission: Admission): FailureRecord | undefined {
  for (const link of chain(error)) {
    const code = codeOf(link);
    if (code === '57014') return { category: 'statement_timeout', sqlstate: code };
    if (code === '55P03') return { category: 'lock_timeout', sqlstate: code };
    if (code === 'CONNECT_TIMEOUT') return { category: 'connect_timeout', code };
    if (code === 'ETIMEDOUT') return { category: admission.rejected ? 'admission_deadline' : 'acquisition_deadline', code };
  }
  return undefined;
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

export type Observed = {
  failure: FailureRecord | undefined;
  sections: readonly object[];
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
  const populated = run.sections.every((section) => Object.values(section).every((value) => value !== null && value !== undefined));
  return exact && populated ? 'complete' : 'partial';
}

export function isAcceptable(verdict: Verdict): boolean {
  return verdict === 'complete' || verdict === 'expected_denial';
}

const uuidPattern = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

export function uuidsIn(value: unknown): string[] {
  return [...new Set(JSON.stringify(value).match(uuidPattern)?.map((uuid) => uuid.toLowerCase()) ?? [])];
}
