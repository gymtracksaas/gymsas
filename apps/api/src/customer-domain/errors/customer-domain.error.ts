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
  GYM_EXPORT_RUNNING: [409, 'Conflict', 'An export of this gym is already running'],
  GYM_EXPORT_OUTDATED: [409, 'Conflict', 'Gym export is outdated'],
  GYM_EXPORT_TOO_LARGE: [413, 'Payload Too Large', 'Export exceeds the allowed size'],
  IMPORT_FILE_TOO_LARGE: [413, 'Payload Too Large', 'Import file exceeds 5 MiB'],
  IMPORT_FILE_EMPTY: [400, 'Bad Request', 'Import file is empty'],
  IMPORT_FILE_UNSUPPORTED_TYPE: [400, 'Bad Request', 'Use a CSV, XLSX or XLS file'],
  IMPORT_FILE_DAMAGED: [400, 'Bad Request', 'Import file is damaged or unreadable'],
  IMPORT_FILE_PASSWORD_PROTECTED: [400, 'Bad Request', 'Import file is password protected'],
  IMPORT_FILE_UNPACKED_TOO_LARGE: [413, 'Payload Too Large', 'Import file expands beyond allowed size'],
  IMPORT_FILE_TOO_MANY_ROWS: [400, 'Bad Request', 'Import file exceeds 2000 rows'],
  IMPORT_FILE_TIMEOUT: [408, 'Request Timeout', 'Import file took too long to read'],
  IMPORT_DRAFT_EXPIRED: [410, 'Gone', 'Import draft has expired'],
  IMPORT_DRAFT_CANCELLED: [409, 'Conflict', 'Import draft was cancelled'],
  IMPORT_DRAFT_NOT_EDITABLE: [409, 'Conflict', 'Import draft is no longer a draft'],
  IMPORT_SELECTION_EMPTY: [400, 'Bad Request', 'Select at least one row to import'],
  IMPORT_SELECTION_LIMIT_REACHED: [409, 'Conflict', 'Selection exceeds available free places'],
  PREPARED_IMPORTS_DISABLED: [409, 'Conflict', 'Prepared imports are switched off'],
  PREPARED_IMPORT_WAITING: [409, 'Conflict', 'The owner has not answered the last prepared import'],
  IMPORT_UNDO_EXPIRED: [409, 'Conflict', 'Import undo deadline has passed'],
  PHOTO_TOO_LARGE: [413, 'Payload Too Large', 'Profile photo upload exceeds 1 MiB'],
  INVALID_PHOTO: [400, 'Bad Request', 'Use a JPEG, PNG or WebP image'],
  CASH_CODE_REQUIRED: [409, 'Conflict', 'Configure a personal cash code first'],
  CASH_CODE_INVALID: [403, 'Forbidden', 'Cash code refused'],
  CASH_CODE_LOCKED: [429, 'Too Many Requests', 'Cash code temporarily locked'],
  PRICE_CHANGE_INVALID: [400, 'Bad Request', 'The final price must be above 0 and differ from the normal price'],
  PRICE_CHANGE_REASON_REQUIRED: [400, 'Bad Request', 'A price change needs a reason'],
  OFFER_PRICE_INVALID: [400, 'Bad Request', 'The offer must lower the price of every plan and keep it above 0'],
  REAUTH_REQUIRED: [403, 'Forbidden', 'Fresh authentication required'],
  NOT_FOUND: [404, 'Not Found', 'Resource not found'],
  ORGANIZATION_NOT_ACTIVE: [409, 'Conflict', 'Organization is not active'],
  SITE_LIMIT_REACHED: [409, 'Conflict', 'Site limit reached'],
  MEMBER_LIMIT_REACHED: [409, 'Conflict', 'Member limit reached'],
  MEMBERSHIP_STILL_RUNNING: [409, 'Conflict', 'The member has a membership that is still running'],
  MEMBER_ARCHIVED: [409, 'Conflict', 'The member is archived'],
  COVERAGE_BATCH_TOO_LARGE: [409, 'Conflict', 'Plus de 500 membres'],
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
  planNames?: string[];
};

export class CustomerDomainError extends HttpException {
  constructor(
    code: CustomerErrorCode,
    readonly authFailure?: AuthorizationDenial | CredentialGateFailureCategory,
    details: Pick<CustomerErrorResponse, 'planNames'> = {},
  ) {
    const [statusCode, error, message] = customerErrorDefinitions[code];
    super(
      { statusCode, error, code, message, ...details } satisfies CustomerErrorResponse,
      statusCode,
    );
  }
}

export function invalidRequest(): never {
  throw new CustomerDomainError('VALIDATION_ERROR');
}
