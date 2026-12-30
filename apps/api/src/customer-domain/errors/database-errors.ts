import { CustomerDomainError } from './customer-domain.error.js';
import { CredentialGateReadException } from '../../auth/credential-gate.service.js';
import { pgConstraint } from '../../database/unique-violation.js';
import { attachSanitizedErrorMetadata } from '../../telemetry/telemetry.errors.js';
import { isDatabaseTimeout } from '../../telemetry/telemetry.database.js';

export type CustomerDatabaseFailure =
  | 'member-limit'
  | 'business-conflict'
  | 'forbidden'
  | 'transient'
  | 'internal';

/**
 * Deliberate GYM-39 SQLSTATE classification.
 *
 * Only three outcomes are ever distinguished:
 *
 *  - `business-conflict` (409). An expected integrity failure that is a bounded
 *    business persistence conflict: a foreign key or unique violation. These are
 *    race-condition backstops, because the request contract already resolves
 *    related resources through scoped lookups before writing. The response is a
 *    static generic message, so it cannot reveal whether the referenced row
 *    exists.
 *
 *  - `transient` (503). Recognized database connectivity, pool and concurrency
 *    failures. Serialization failure (`40001`) and deadlock detected (`40P01`)
 *    belong here and must never be reported as a business conflict: they say
 *    nothing about the caller's data, and calling them a conflict would invite a
 *    UI to prompt for corrective input that cannot fix them.
 *
 *  - `internal` (500). Everything else, including `23514` check violations.
 *    Every CHECK constraint on the three customer tables
 *    (customers_first_name_check, customers_last_name_check,
 *    customers_status_check, membership_plans_name_check,
 *    membership_plans_duration_months_check, membership_plans_price_check,
 *    membership_plans_currency_check, memberships_dates_check and
 *    memberships_status_check) mirrors a field this API prevalidates in the
 *    request contract, so reaching one means the validator and the canonical SQL
 *    have drifted. Surfacing that as a 409 would mislabel a defect as a caller
 *    error and hide it.
 *
 * `42501` insufficient_privilege maps to `forbidden` (403): with the restricted
 * runtime role that is an RLS policy or column-grant denial, for example a
 * Manager inserting at a site they are not assigned.
 *
 * No code path reads a message, table name, constraint name or credential, so
 * internal diagnostics cannot reach a client.
 */
const MEMBER_LIMIT_CODES = new Set([
  'GT001',
]);

const BUSINESS_CONFLICT_CODES = new Set([
  '23503', // foreign_key_violation
  '23505', // unique_violation
  '23P01',
]);

const FORBIDDEN_CODES = new Set([
  '42501', // insufficient_privilege
]);

const MISSING_MEMBER_FOREIGN_KEYS = new Set([
  'member_archive_events_customer_fkey',
  'member_import_rows_customer_fkey',
  'member_reminders_customer_fkey',
  'member_reminders_membership_fkey',
  'member_site_moves_customer_fkey',
  'membership_periods_membership_fkey',
  'memberships_customer_fkey',
  'site_closure_extension_days_membership_fkey',
  'site_closure_extension_periods_membership_fkey',
  'site_closure_extensions_customer_fkey',
  'site_closure_extensions_membership_fkey',
  'audit_event_personal_values_member_fkey',
  'member_auto_archive_work_organization_id_customer_id_fkey',
]);

function isMissingMemberForeignKey(error: unknown): boolean {
  if (!databaseCodes(error).includes('23503')) return false;
  const constraint = pgConstraint(error);
  return constraint !== undefined && MISSING_MEMBER_FOREIGN_KEYS.has(constraint);
}

const TRANSIENT_CODES = new Set([
  '40001', // serialization_failure
  '40P01', // deadlock_detected
  '55P03', // lock_not_available
  '53300', // too_many_connections
  '57P01', // admin_shutdown
  '57P02', // crash_shutdown
  '57P03', // cannot_connect_now
  'ECONNREFUSED',
  'CONNECT_TIMEOUT',
  'ETIMEDOUT',
  'EMAXCONNSESSION',
  'EPIPE',
  'ECONNRESET',
  'ENOTFOUND',
]);

/**
 * Collect candidate driver codes from an error and its nested causes. Drizzle
 * rethrows the postgres.js error as `cause`, and postgres.js may wrap several
 * statement failures in an `AggregateError.errors` array, so both are followed.
 * Cycles terminate instead of hanging, and only string codes are trusted.
 */
function databaseCodes(error: unknown): string[] {
  const codes: string[] = [];
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  for (let index = 0; index < queue.length; index++) {
    const current = queue[index];
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    if ('code' in current && typeof current.code === 'string') codes.push(current.code);
    else if (
      current instanceof Error &&
      current.message === 'timeout exceeded when trying to connect'
    ) {
      codes.push('ETIMEDOUT');
    }
    if ('cause' in current && current.cause !== undefined) queue.push(current.cause);
    if ('errors' in current && Array.isArray(current.errors)) {
      const errors: readonly unknown[] = current.errors;
      for (const error of errors) queue.push(error);
    }
  }
  return codes;
}

export function isRecoverableReceiptTimeout(error: unknown): boolean {
  const codes = databaseCodes(error);
  return codes.length > 0 && codes.every(code => code === '55P03' || code === '57014');
}

export function classifyCustomerDatabaseError(
  error: unknown,
): CustomerDatabaseFailure {
  for (const code of databaseCodes(error)) {
    if (MEMBER_LIMIT_CODES.has(code)) return 'member-limit';
    if (BUSINESS_CONFLICT_CODES.has(code)) return 'business-conflict';
    if (FORBIDDEN_CODES.has(code)) return 'forbidden';
    // Class 08 is the SQLSTATE connection-exception class; treat the whole class
    // as a recognized connectivity failure.
    if (TRANSIENT_CODES.has(code) || code.startsWith('08')) return 'transient';
  }
  return isDatabaseTimeout(error) ? 'transient' : 'internal';
}

export function translateCustomerDatabaseError(
  error: unknown,
): CustomerDomainError {
  if (error instanceof CustomerDomainError) return error;
  if (error instanceof CredentialGateReadException) {
    const status = error.getStatus();
    return new CustomerDomainError(
      status === 401 ? 'UNAUTHENTICATED' : status === 503 ? 'SERVICE_UNAVAILABLE' : 'FORBIDDEN',
      status === 503 ? (error.failureCategory ?? 'credential_gate_unavailable') : 'credential_gate_denied',
    );
  }
  if (isMissingMemberForeignKey(error)) return new CustomerDomainError('NOT_FOUND');
  switch (classifyCustomerDatabaseError(error)) {
    case 'member-limit':
      return new CustomerDomainError('MEMBER_LIMIT_REACHED');
    case 'business-conflict':
      return new CustomerDomainError('BUSINESS_CONFLICT');
    case 'forbidden':
      return new CustomerDomainError('FORBIDDEN');
    case 'transient': {
      const translated = new CustomerDomainError('SERVICE_UNAVAILABLE');
      attachSanitizedErrorMetadata(translated, error);
      return translated;
    }
    case 'internal': {
      const translated = new CustomerDomainError('INTERNAL_ERROR');
      attachSanitizedErrorMetadata(translated, error);
      return translated;
    }
  }
}