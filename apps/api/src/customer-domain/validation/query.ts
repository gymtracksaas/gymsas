import { invalidRequest } from '../errors/customer-domain.error.js';

export const PAGINATION = {
  defaultLimit: 25,
  maxLimit: 100,
  defaultOffset: 0,
  maxOffset: 100000,
} as const;
export type Pagination = { limit: number; offset: number };
export function literalSearchPattern(term: string): string {
  return `%${term.replace(/[!%_]/g, (character) => `!${character}`)}%`;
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
