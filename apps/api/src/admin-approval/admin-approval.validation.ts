import { BadRequestException } from '@nestjs/common';

import {
  adminApplicationId,
  adminDecisionVersion,
} from '../admin-applications/admin-applications.validation.js';

/**
 * The input contract of the approval routes (GYM-78).
 *
 * The rules are reused, not forked: the identifier and the decision version
 * are the ones the review route already enforces, and the body accepts exactly
 * one key so a differently named version cannot be dropped silently while the
 * request proceeds without optimistic concurrency.
 *
 * The organization, the principal, the role, the status, the site fields and
 * the operation state are never accepted from the browser: they are
 * server-owned, and a caller-supplied organization id is never an
 * entitlement.
 */
export function adminApproveBody(body: unknown): { decisionVersion: number } {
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

export { adminApplicationId };
