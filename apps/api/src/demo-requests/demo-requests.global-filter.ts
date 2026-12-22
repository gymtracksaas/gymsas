import { Catch, HttpException, HttpStatus, Injectable, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';

import {
  DEMO_REQUEST_CACHE_CONTROL,
  translateDemoRequestError,
} from './demo-requests.filter.js';
import { isPublicDemoIntakeRequest } from './demo-request-route.js';
import { reportFilterUnexpectedError } from '../telemetry/telemetry.errors.js';

const TRANSIENT_ERROR_CODES = new Set([
  '57014',
  '57P01',
  '57P02',
  '57P03',
  '40001',
  '40P01',
  '55P03',
  '53300',
  'ETIMEDOUT',
  'CONNECT_TIMEOUT',
  'ECONNREFUSED',
  'ECONNRESET',
]);

function isTransientDatabaseError(exception: unknown): boolean {
  if (exception instanceof HttpException) return false;
  const seen = new Set<unknown>();
  const queue: unknown[] = [exception];
  let visited = 0;
  while (queue.length > 0 && visited < 32) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    visited += 1;
    const candidate = current as { code?: unknown; cause?: unknown; errors?: unknown };
    if (typeof candidate.code === 'string') {
      if (TRANSIENT_ERROR_CODES.has(candidate.code) || candidate.code.startsWith('08')) {
        return true;
      }
    }
    if (candidate.cause !== undefined) queue.push(candidate.cause);
    if (Array.isArray(candidate.errors)) {
      const nested: unknown[] = candidate.errors;
      for (const item of nested) queue.push(item);
    }
  }
  return false;
}

@Injectable()
@Catch()
export class DemoRequestScopedExceptionFilter extends BaseExceptionFilter {
  constructor(adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  private resolveDelegatedStatus(exception: unknown): number {
    if (exception instanceof HttpException) return exception.getStatus();
    if (this.isHttpError(exception) && typeof exception.statusCode === 'number') {
      return exception.statusCode;
    }
    return 500;
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<Request>();
    if (!isPublicDemoIntakeRequest(request)) {
      if (isTransientDatabaseError(exception)) {
        const response = host.switchToHttp().getResponse<Response>();
        reportFilterUnexpectedError({
          request,
          status: HttpStatus.SERVICE_UNAVAILABLE,
          errorCategory: 'database_unavailable',
          errorCode: 'SERVICE_UNAVAILABLE',
          exception,
        });
        if (this.applicationRef && !this.applicationRef.isHeadersSent(response)) {
          response.setHeader('Cache-Control', DEMO_REQUEST_CACHE_CONTROL);
          this.applicationRef.reply(
            response,
            {
              statusCode: HttpStatus.SERVICE_UNAVAILABLE,
              code: 'SERVICE_UNAVAILABLE',
              message: 'Service temporarily unavailable',
            },
            HttpStatus.SERVICE_UNAVAILABLE,
          );
        } else if (!response.writableEnded) {
          response.destroy();
        }
        return;
      }
      const delegatedStatus = this.resolveDelegatedStatus(exception);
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