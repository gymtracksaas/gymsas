import { authenticationFailures } from '../../telemetry/telemetry.request.js';
import {
  ArgumentsHost,
  Catch,
  HttpException,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { CredentialGateReadException, isCredentialGateResponse } from '../../auth/credential-gate.service.js';
import { PlatformAdminDenied } from '../../platform-admin/platform-admin.service.js';
import {
  CustomerDomainError,
  type CustomerErrorCode,
} from './customer-domain.error.js';
import { translateCustomerDatabaseError } from './database-errors.js';
import { reportFilterUnexpectedError } from '../../telemetry/telemetry.errors.js';

const CUSTOMER_CACHE_CONTROL = 'private, no-store';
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

@Catch()
export class CustomerDomainExceptionFilter implements ExceptionFilter {
  catch(error: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request =
      typeof http.getRequest === 'function' ? http.getRequest<Request>() : undefined;
    const response = http.getResponse<Response>();
    setCustomerCacheControl(response);
    const safe =
      error instanceof HttpException
        ? error instanceof CustomerDomainError || error instanceof CredentialGateReadException
          ? error
          : new CustomerDomainError(errorCode(error))
        : translateCustomerDatabaseError(error);
    if (request && safe instanceof CustomerDomainError && safe.authFailure) {
      authenticationFailures.set(request, safe.authFailure);
    }
    if (request && error instanceof PlatformAdminDenied) {
      authenticationFailures.set(request, 'platform_admin_denied');
    }
    if (request && error instanceof HttpException && isCredentialGateResponse(error.getResponse())) {
      authenticationFailures.set(
        request,
        error.getStatus() === 503
          ? (error instanceof CredentialGateReadException && error.failureCategory
            ? error.failureCategory
            : 'credential_gate_unavailable')
          : 'credential_gate_denied',
      );
    }
    if (safe.getStatus() >= 500) {
      const responseBody = safe.getResponse();
      const code =
        typeof responseBody === 'object' &&
        responseBody !== null &&
        'code' in responseBody &&
        typeof responseBody.code === 'string'
          ? responseBody.code
          : undefined;
      reportFilterUnexpectedError({
        request,
        status: safe.getStatus(),
        errorCategory: 'customer_domain_unexpected',
        errorCode: code,
        exception: error,
      });
    }
    response.status(safe.getStatus()).json(safe.getResponse());
  }
}