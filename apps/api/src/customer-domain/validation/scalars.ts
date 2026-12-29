import { CustomerDomainError, invalidRequest } from '../errors/customer-domain.error.js';
import { normalizePhone } from './phone.js';

// Canonical hyphenated UUID with a version nibble of 1-8 and an RFC 4122
// variant nibble of 8/9/a/b. Case-insensitive input, lowercase normalized
// output. This is deliberately stricter than the generic 8-4-4-4-12 hex shape:
// a random 36-character hex string is not a UUID this API accepts.
export const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) invalidRequest();
  return value.toLowerCase();
}
export function organizationHeader(value: unknown): string {
  return uuid(value);
}

const MAX_CONFIRMED_DUPLICATES = 5;

export function confirmedDuplicateIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > MAX_CONFIRMED_DUPLICATES) invalidRequest();
  const ids = value.map((entry: unknown) => uuid(entry));
  if (new Set(ids).size !== ids.length) invalidRequest();
  return ids;
}

const MAX_SEARCH_LENGTH = 100;

/**
 * Bounded `q` search input for GET /members and GET /membership-plans.
 *
 * Blank or whitespace-only means "no search" and normalizes to undefined so the
 * key is omitted from the validated query entirely.
 */
export function searchTerm(value: unknown): string | undefined {
  if (typeof value !== 'string') invalidRequest();
  const result = value.trim();
  if (result.length === 0) return undefined;
  if (result.length > MAX_SEARCH_LENGTH) invalidRequest();
  return result;
}
export function trimmedText(value: unknown, max: number): string {
  if (typeof value !== 'string') invalidRequest();
  const result = value.trim();
  if (result.length < 1 || result.length > max) invalidRequest();
  return result;
}
export function memberFullName(value: unknown): string {
  return trimmedText(value, 200);
}
export function memberName(value: unknown): string {
  return trimmedText(value, 100);
}
export function planName(value: unknown): string {
  return trimmedText(value, 150);
}
export function description(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.trim().length > 2000) invalidRequest();
  return value.trim() || null;
}
export function nullable<T>(
  validator: (value: unknown) => T,
): (value: unknown) => T | null {
  return (value) => (value === null ? null : validator(value));
}
export function phone(value: unknown): string {
  if (typeof value !== 'string') throw new CustomerDomainError('INVALID_MEMBER_PHONE');
  const result = normalizePhone(value);
  if (result === null) throw new CustomerDomainError('INVALID_MEMBER_PHONE');
  return result;
}

export function email(value: unknown): string {
  if (typeof value !== 'string') throw new CustomerDomainError('INVALID_MEMBER_EMAIL');
  const result = value.trim();
  const parts = result.split('@');
  const [local = '', domain = ''] = parts;
  if (
    result.length > 255 ||
    !/^[\x21-\x7e]+$/.test(result) ||
    parts.length !== 2
  )
    throw new CustomerDomainError('INVALID_MEMBER_EMAIL');
  if (
    local.length > 64 ||
    !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..')
  )
    throw new CustomerDomainError('INVALID_MEMBER_EMAIL');
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((label) => !validDomainLabel(label)))
    throw new CustomerDomainError('INVALID_MEMBER_EMAIL');
  return `${local}@${domain.toLowerCase()}`;
}
function validDomainLabel(label: string): boolean {
  return (
    label.length > 0 &&
    label.length <= 63 &&
    /^[a-zA-Z0-9-]+$/.test(label) &&
    !label.startsWith('-') &&
    !label.endsWith('-')
  );
}
export function price(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/.test(value)
  )
    invalidRequest();
  return value;
}
export function date(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) ||
    value.startsWith('0000')
  )
    invalidRequest();
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    !Number.isFinite(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  )
    invalidRequest();
  return value;
}
export function dateRange(startDate: string, endDate: string): void {
  if (date(endDate) < date(startDate)) invalidRequest();
}
export function enumValue<const T extends readonly string[]>(
  values: T,
): (value: unknown) => T[number] {
  return (value) => {
    const found = values.find((entry) => entry === value);
    if (found === undefined) invalidRequest();
    return found;
  };
}
export function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') invalidRequest();
  return value;
}
export function durationMonths(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > 2147483647
  )
    invalidRequest();
  return value;
}
export function wholeNumber(min: number, max: number): (value: unknown) => number {
  return (value) => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) invalidRequest();
    return value;
  };
}
export function currency(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) invalidRequest();
  return value;
}
