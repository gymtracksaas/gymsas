import { ConflictException } from '@nestjs/common';

import type { ApprovalConflictCode } from './provisioning-decision.js';

/**
 * The fixed messages of the approval conflicts.
 *
 * The browser classifies on the code, never on the prose, and the transport
 * discards backend message text anyway. Every message here is fixed.
 */
const APPROVAL_CONFLICT_MESSAGES: Record<ApprovalConflictCode, string> = {
  APPLICATION_DECISION_STALE: 'The stored decision version moved on',
  APPLICATION_ALREADY_DECIDED: 'This application was already decided',
  APPROVAL_IN_PROGRESS: 'Provisioning is already in progress for this application',
  APPROVAL_RECONCILIATION_REQUIRED:
    'This application needs reconciliation before provisioning can continue',
  APPROVAL_HELD: 'Provisioning is on hold for this application',
};

/**
 * A typed conflict with a sanitized code.
 *
 * The code is a closed set of uppercase tokens, so the browser can tell the
 * approval conflicts apart from the lifecycle conflicts of the organization
 * routes without parsing a sentence.
 */
export function approvalConflict(code: ApprovalConflictCode): ConflictException {
  return new ConflictException({
    statusCode: 409,
    code,
    message: APPROVAL_CONFLICT_MESSAGES[code],
  });
}
