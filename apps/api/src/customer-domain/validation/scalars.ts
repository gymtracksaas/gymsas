import { invalidRequest } from '../errors/customer-domain.error.js';

export function uuid(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    invalidRequest();
  return value.toLowerCase();
}
export function organizationHeader(value: unknown): string {
  return uuid(value);
}

export function trimmedText(value: unknown, max: number): string {
  if (typeof value !== 'string') invalidRequest();
  const result = value.trim();
  if (result.length < 1 || result.length > max) invalidRequest();
  return result;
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
  if (typeof value !== 'string') invalidRequest();
  const result = value.trim().replace(/[ ()-]/g, '');
  if (/^0[5-7][0-9]{8}$/.test(result)) return `+212${result.slice(1)}`;
  if (!/^\+[1-9][0-9]{7,14}$/.test(result)) invalidRequest();
  return result;
}

export function email(value: unknown): string {
  if (typeof value !== 'string') invalidRequest();
  const result = value.trim();
  const parts = result.split('@');
  const [local = '', domain = ''] = parts;
  if (
    result.length > 255 ||
    !/^[\x21-\x7e]+$/.test(result) ||
    parts.length !== 2
  )
    invalidRequest();
  if (
    local.length > 64 ||
    !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
    local.startsWith('.') ||
    local.endsWith('.') ||
    local.includes('..')
  )
    invalidRequest();
  const labels = domain.split('.');
  if (labels.length < 2 || labels.some((label) => !validDomainLabel(label)))
    invalidRequest();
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
export function currency(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value)) invalidRequest();
  return value;
}
