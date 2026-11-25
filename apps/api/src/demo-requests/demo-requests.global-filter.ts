import { Catch, HttpException, Injectable, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';

import {
  DEMO_REQUEST_CACHE_CONTROL,
  translateDemoRequestError,
} from './demo-requests.filter.js';
import { isPublicDemoIntakeRequest } from './demo-request-route.js';
import { reportFilterUnexpectedError } from '../telemetry/telemetry.errors.js';

function resolveDelegatedStatus(exception: unknown): number {
  if (exception instanceof HttpException) return exception.getStatus();
  if (exception && typeof exception === 'object') {
    const candidate = exception as { statusCode?: unknown; status?: unknown };
    if (
      typeof candidate.statusCode === 'number' &&
      Number.isInteger(candidate.statusCode) &&
      candidate.statusCode >= 400 &&
      candidate.statusCode <= 599
    ) {
      return candidate.statusCode;
    }
    if (
      typeof candidate.status === 'number' &&
      Number.isInteger(candidate.status) &&
      candidate.status >= 400 &&
      candidate.status <= 599
    ) {
      return candidate.status;
    }
  }
  return 500;
}

@Injectable()
@Catch()
export class DemoRequestScopedExceptionFilter extends BaseExceptionFilter {
  constructor(adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<Request>();
    if (!isPublicDemoIntakeRequest(request)) {
      const delegatedStatus = resolveDelegatedStatus(exception);
      if (delegatedStatus >= 500) {
        reportFilterUnexpectedError({
          request,
          status: delegatedStatus,
          errorCategory: 'unhandled_unexpected',
          exception,
        });
      }
      super.catch(exception, host);
      return;
    }
    if (
      exception instanceof HttpException &&
      (exception.getStatus() === 404 || exception.getStatus() === 405)
    ) {
      super.catch(exception, host);
      return;
    }

    const response = host.switchToHttp().getResponse<Response>();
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
}