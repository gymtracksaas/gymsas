import { HttpException } from '@nestjs/common';

export const customerErrorDefinitions = {
  VALIDATION_ERROR: [400, 'Bad Request', 'Invalid request'],
  INVALID_MEMBER_PHONE: [400, 'Bad Request', 'Invalid member phone'],
  INVALID_MEMBER_EMAIL: [400, 'Bad Request', 'Invalid member email'],
  UNAUTHENTICATED: [401, 'Unauthorized', 'Not authenticated'],
  FORBIDDEN: [403, 'Forbidden', 'Access denied'],
  NOT_FOUND: [404, 'Not Found', 'Resource not found'],
  ORGANIZATION_NOT_ACTIVE: [409, 'Conflict', 'Organization is not active'],
  SITE_LIMIT_REACHED: [409, 'Conflict', 'Site limit reached'],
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
  constructor(code: CustomerErrorCode) {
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
