import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { reportFilterUnexpectedError } from '../telemetry/telemetry.errors.js';
import { PasswordRecoveryError } from './password-recovery.contract.js';

function translate(exception: unknown): PasswordRecoveryError {
  if (exception instanceof PasswordRecoveryError) return exception;
  const rejectedBody =
    (exception instanceof HttpException && exception.getStatus() < 500) ||
    (typeof exception === 'object' &&
      exception !== null &&
      'type' in exception &&
      (exception.type === 'entity.parse.failed' || exception.type === 'entity.too.large'));
  return new PasswordRecoveryError(rejectedBody ? 'VALIDATION_ERROR' : 'SERVICE_UNAVAILABLE');
}

@Catch()
export class PasswordRecoveryExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<Request>();
    const response = host.switchToHttp().getResponse<Response>();
    const error = translate(exception);
    const status = error.getStatus();
    if (status >= 500) {
      reportFilterUnexpectedError({
        request,
        status,
        errorCategory: 'password_recovery_unexpected',
        errorCode: error.code,
        exception,
      });
    }
    response.setHeader('Cache-Control', 'no-store');
    response.status(status).json(error.getResponse());
  }
}
