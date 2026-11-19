import { Catch, HttpException, Injectable, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';

import {
  DEMO_REQUEST_CACHE_CONTROL,
  translateDemoRequestError,
} from './demo-requests.filter.js';
import { isPublicDemoIntakeRequest } from './demo-request-route.js';

/**
 * Global safety net for the public demo intake only.
 *
 * Express parses JSON before Nest selects the controller, so a malformed or
 * oversized body never reaches the controller-scoped filter and Nest's default
 * message can echo raw input. This filter maps failures of the public intake
 * operation to the fixed demo contract and delegates every other request to
 * the stock Nest filter.
 *
 * The scope is the operation, not the path prefix: the Platform Admin review
 * routes live under `/demo-requests` as well, and their 400/401/403/404/409
 * answers must keep their meaning instead of becoming a public 503.
 */
@Injectable()
@Catch()
export class DemoRequestScopedExceptionFilter extends BaseExceptionFilter {
  constructor(adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<Request>();
    // Only the anonymous intake operation is translated. Express route matching
    // is case-insensitive and ignores a trailing slash, so the guard matches
    // that normalization; the Admin review routes under the same path keep
    // their own status codes.
    if (!isPublicDemoIntakeRequest(request)) {
      super.catch(exception, host);
      return;
    }
    // Missing routes and unsupported methods are HTTP routing facts, not a
    // public intake failure. Preserve the stock 404/405 rather than claiming a
    // service outage.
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
    if (error.code === 'RATE_LIMITED' && error.body.retryAfterSeconds !== undefined) {
      response.setHeader('Retry-After', String(error.body.retryAfterSeconds));
    }
    response.status(error.status).json(error.body);
  }
}
