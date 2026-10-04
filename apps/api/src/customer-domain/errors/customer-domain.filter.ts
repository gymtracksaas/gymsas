import {
  ArgumentsHost,
  Catch,
  HttpException,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';
import {
  CustomerDomainError,
  type CustomerErrorCode,
} from './customer-domain.error.js';
import { translateCustomerDatabaseError } from './database-errors.js';

export const CUSTOMER_CACHE_CONTROL = 'private, no-store';
export function setCustomerCacheControl(
  response: Pick<Response, 'setHeader'>,
): void {
  response.setHeader('Cache-Control', CUSTOMER_CACHE_CONTROL);
}

function errorCode(error: unknown): CustomerErrorCode {
  if (!(error instanceof HttpException)) return 'INTERNAL_ERROR';
  const codes: Record<number, CustomerErrorCode> = {
    400: 'VALIDATION_ERROR',
    401: 'UNAUTHENTICATED',
    403: 'FORBIDDEN',
    404: 'NOT_FOUND',
    409: 'BUSINESS_CONFLICT',
    503: 'SERVICE_UNAVAILABLE',
  };
  return codes[error.getStatus()] ?? 'INTERNAL_ERROR';
}

// Bind on future customer controllers, never globally. This also covers guard errors.
@Catch()
export class CustomerDomainExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    setCustomerCacheControl(response);
    const safe =
      error instanceof HttpException
        ? error instanceof CustomerDomainError
          ? error
          : new CustomerDomainError(errorCode(error))
        : translateCustomerDatabaseError(error);
    response.status(safe.getStatus()).json(safe.getResponse());
  }
}
