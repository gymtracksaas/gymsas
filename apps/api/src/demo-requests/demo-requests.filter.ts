import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import { DemoRequestError } from './demo-requests.contract.js';
import { reportFilterUnexpectedError } from '../telemetry/telemetry.errors.js';

export const DEMO_REQUEST_CACHE_CONTROL = 'no-store';

@Catch()
export class DemoRequestExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<Request>();
    const response = host.switchToHttp().getResponse<Response>();
    respondToDemoRequestError(exception, request, response);
  }
}

export function respondToDemoRequestError(
  exception: unknown,
  request: Request,
  response: Response,
): void {
  response.setHeader('Cache-Control', DEMO_REQUEST_CACHE_CONTROL);

  const error = translateDemoRequestError(exception);
  if (error.status >= 500) {
    reportFilterUnexpectedError({
      request,
      status: error.status,
      errorCategory: 'demo_request_unexpected',
      errorCode: error.code,
      exception,
    });
  }
  if (error.code === 'RATE_LIMITED' && error.body.retryAfterSeconds !== undefined) {
    response.setHeader('Retry-After', String(error.body.retryAfterSeconds));
  }
  response.status(error.status).json(error.body);
}

export function translateDemoRequestError(exception: unknown): DemoRequestError {
  if (exception instanceof DemoRequestError) return exception;

  if (exception !== null && typeof exception === 'object' && 'type' in exception) {
    if (exception.type === 'entity.parse.failed') {
      return new DemoRequestError('VALIDATION_ERROR');
    }
    if (exception.type === 'entity.too.large') {
      return new DemoRequestError('PAYLOAD_TOO_LARGE');
    }
  }

  if (exception instanceof HttpException) {
    switch (exception.getStatus()) {
      case 400:
        return new DemoRequestError('VALIDATION_ERROR');
      case 413:
        return new DemoRequestError('PAYLOAD_TOO_LARGE');
      case 429:
        return new DemoRequestError('RATE_LIMITED', { retryAfterSeconds: 60 });
      default:
        break;
    }
  }

  return new DemoRequestError('SERVICE_UNAVAILABLE');
}