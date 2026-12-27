import { invalidRequest } from '../errors/customer-domain.error.js';

export const PAGINATION = {
  defaultLimit: 25,
  maxLimit: 100,
  defaultOffset: 0,
  maxOffset: 100000,
} as const;
export type Pagination = { limit: number; offset: number };
export function displayedMemberNumber(term: string): bigint | undefined {
  const match = /^GT-([0-9]{6,19})$/i.exec(term);
  if (!match) return undefined;
  const number = BigInt(match[1]);
  if (number < 1n || number > 9223372036854775807n ||
      number.toString().padStart(6, '0') !== match[1]) return undefined;
  return number;
}

export function memberCodeTerm(term: string): number | undefined {
  return /^[1-9][0-9]{2,8}$/.test(term) ? Number(term) : undefined;
}

export function phoneLastDigits(term: string): string | undefined {
  const digits = term.replace(/[ \u00a0\u202f.()-]/g, '');
  return /^[0-9]{4,15}$/.test(digits) ? digits : undefined;
}

export function literalPrefixPattern(term: string): string {
  return `${term.replace(/[!%_]/g, (character) => `!${character}`)}%`;
}
// Use the raw Express originalUrl so a custom query parser cannot hide duplicates.
export function rawCustomerQuery(originalUrl: string): URLSearchParams {
  const separator = originalUrl.indexOf('?');
  return new URLSearchParams(
    separator < 0 ? '' : originalUrl.slice(separator + 1),
  );
}
export function queryRecord(
  value: unknown,
  allowed: readonly string[],
): Record<string, string> {
  if (value instanceof URLSearchParams) {
    const result: Record<string, string> = {};
    for (const [key, entry] of value) {
      if (!allowed.includes(key) || Object.hasOwn(result, key))
        invalidRequest();
      result[key] = entry;
    }
    return result;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    invalidRequest();
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!allowed.includes(key) || typeof entry !== 'string') invalidRequest();
    result[key] = entry;
  }
  return result;
}
function integerQuery(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined) return fallback;
  if (!/^[0-9]+$/.test(value)) invalidRequest();
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max)
    invalidRequest();
  return result;
}
export function pagination(query: Record<string, string>): Pagination {
  return {
    limit: integerQuery(
      query.limit,
      PAGINATION.defaultLimit,
      1,
      PAGINATION.maxLimit,
    ),
    offset: integerQuery(
      query.offset,
      PAGINATION.defaultOffset,
      0,
      PAGINATION.maxOffset,
    ),
  };
}
