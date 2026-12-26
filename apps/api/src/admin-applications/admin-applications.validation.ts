import { BadRequestException } from '@nestjs/common';

import { PAGINATION } from '../customer-domain/validation/query.js';
import { UUID_PATTERN } from '../customer-domain/validation/scalars.js';

/**
 * Input contract of the Platform Admin application review routes.
 *
 * Every value arrives from the browser and is therefore unknown. The rules
 * reuse the repository's canonical patterns and bounds (the same UUID pattern
 * and the same pagination window the customer domain uses) but reject instead
 * of clamping: a malformed or out-of-range value is a client error, not
 * something to silently correct.
 */

/** The stored workflow states of an application. */
const ADMIN_APPLICATION_STATUSES = ['pending', 'rejected', 'approved'] as const;
export type AdminApplicationStatus = (typeof ADMIN_APPLICATION_STATUSES)[number];

/** The queue can also list every stored state. */
const ADMIN_APPLICATION_STATUS_FILTERS = [...ADMIN_APPLICATION_STATUSES, 'all'] as const;
export type AdminApplicationStatusFilter =
  (typeof ADMIN_APPLICATION_STATUS_FILTERS)[number];

export interface AdminApplicationPagination {
  readonly limit: number;
  readonly offset: number;
}

/** A strict, bounded integer query value. */
function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) {
    throw new BadRequestException(`Invalid ${name}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new BadRequestException(`Invalid ${name}`);
  }
  return parsed;
}

export function adminApplicationStatusFilter(
  value: unknown,
): AdminApplicationStatusFilter {
  if (value === undefined) return 'pending';
  if (
    typeof value !== 'string' ||
    !(ADMIN_APPLICATION_STATUS_FILTERS as readonly string[]).includes(value)
  ) {
    throw new BadRequestException('Invalid status');
  }
  return value as AdminApplicationStatusFilter;
}

export function adminApplicationPagination(query: {
  limit?: unknown;
  offset?: unknown;
}): AdminApplicationPagination {
  return {
    limit: boundedInteger(
      query.limit,
      PAGINATION.defaultLimit,
      1,
      PAGINATION.maxLimit,
      'limit',
    ),
    offset: boundedInteger(
      query.offset,
      PAGINATION.defaultOffset,
      0,
      PAGINATION.maxOffset,
      'offset',
    ),
  };
}

export function adminApplicationId(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new BadRequestException('Invalid identifier');
  }
  return value.toLowerCase();
}

/**
 * The expected decision version of a rejection.
 *
 * The version is mandatory: without it a stale Admin could decide an
 * application another Admin already decided. Numeric strings, fractions,
 * negatives, null, arrays and objects are all invalid — the value is a
 * nonnegative safe integer and nothing else.
 */
export function adminDecisionVersion(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < 0
  ) {
    throw new BadRequestException('Invalid decisionVersion');
  }
  return value;
}

/**
 * One canonical field, `decisionVersion`. Any other key is rejected instead of
 * being ignored, so a client that sends a differently named version cannot
 * have its value silently dropped while the request proceeds without
 * optimistic concurrency.
 */
function adminDecisionBody(body: unknown): { decisionVersion: number } {
  if (body === undefined || body === null) {
    throw new BadRequestException('Missing decisionVersion');
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new BadRequestException('Invalid request body');
  }
  const record = body as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 1 || keys[0] !== 'decisionVersion') {
    throw new BadRequestException('Invalid request body');
  }
  return { decisionVersion: adminDecisionVersion(record['decisionVersion']) };
}

export { adminDecisionBody as adminRejectBody, adminDecisionBody };
