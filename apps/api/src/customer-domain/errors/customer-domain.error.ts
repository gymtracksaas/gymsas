import type { CredentialGateFailureCategory } from '../../auth/credential-gate.service.js';
import type { AuthorizationDenial } from '../../telemetry/telemetry.request.js';
import { HttpException } from '@nestjs/common';

export const customerErrorDefinitions = {
  VALIDATION_ERROR: [400, 'Bad Request', 'Invalid request'],
  INVALID_MEMBER_PHONE: [400, 'Bad Request', 'Invalid member phone'],
  INVALID_MEMBER_EMAIL: [400, 'Bad Request', 'Invalid member email'],
  UNAUTHENTICATED: [401, 'Unauthorized', 'Not authenticated'],
  FORBIDDEN: [403, 'Forbidden', 'Access denied'],
  DEADLINE_EXPORT_TOO_LARGE: [413, 'Payload Too Large', 'Too many rows to export'],
  PHOTO_TOO_LARGE: [413, 'Payload Too Large', 'Profile photo upload exceeds 1 MiB'],
  INVALID_PHOTO: [400, 'Bad Request', 'Use a JPEG, PNG or WebP image'],
  CASH_CODE_REQUIRED: [409, 'Conflict', 'Configure a personal cash code first'],
  CASH_CODE_INVALID: [403, 'Forbidden', 'Cash code refused'],
  CASH_CODE_LOCKED: [429, 'Too Many Requests', 'Cash code temporarily locked'],
  REAUTH_REQUIRED: [403, 'Forbidden', 'Fresh authentication required'],
  NOT_FOUND: [404, 'Not Found', 'Resource not found'],
  ORGANIZATION_NOT_ACTIVE: [409, 'Conflict', 'Organization is not active'],
  SITE_LIMIT_REACHED: [409, 'Conflict', 'Site limit reached'],
  MEMBER_LIMIT_REACHED: [409, 'Conflict', 'Member limit reached'],
  MEMBERSHIP_STILL_RUNNING: [409, 'Conflict', 'The member has a membership that is still running'],
  MEMBER_ARCHIVED: [409, 'Conflict', 'The member is archived'],
  BUSINESS_CONFLICT: [409, 'Conflict', 'Operation conflicts with current data'],
  SERVICE_UNAVAILABLE: [
    503,
    'Service Unavailable',
    'Service temporarily unavailable',
  ],
  INTERNAL_ERROR: [500, 'Internal Server Error', 'Unexpected error'],
} as const;
export type CustomerErrorCode = keyof typeof customerErrorDefinitions;
export type CustomerErrorResponse = {
  statusCode: number;
  error: string;
  code: CustomerErrorCode;
  message: string;
};

export class CustomerDomainError extends HttpException {
  constructor(
    code: CustomerErrorCode,
    readonly authFailure?: AuthorizationDenial | CredentialGateFailureCategory,
  ) {
    const [statusCode, error, message] = customerErrorDefinitions[code];
    super(
      { statusCode, error, code, message } satisfies CustomerErrorResponse,
      statusCode,
    );
  }
}

export function invalidRequest(): never {
  throw new CustomerDomainError('VALIDATION_ERROR');
}
