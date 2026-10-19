import { Catch, HttpException, Injectable, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter, HttpAdapterHost } from '@nestjs/core';
import type { Request, Response } from 'express';

import {
  DEMO_REQUEST_CACHE_CONTROL,
  translateDemoRequestError,
} from './demo-requests.filter.js';

/**
 * Global safety net for the public demo route only.
 *
 * Express parses JSON before Nest selects the controller, so a malformed or
 * oversized body never reaches the controller-scoped filter and Nest's default
 * message can echo raw input. This filter maps `/demo-requests` failures to the
 * fixed demo contract and delegates every other path to the stock Nest filter,
 * leaving existing routes' error behavior unchanged.
 */
@Injectable()
@Catch()
export class DemoRequestScopedExceptionFilter extends BaseExceptionFilter {
  constructor(adapterHost: HttpAdapterHost) {
    super(adapterHost.httpAdapter);
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<Request>();
    // Express route matching is case-insensitive by default, so the guard must
    // be too; otherwise `/DEMO-REQUESTS` reaches the handler with the stock
    // filter and a body-parser message that can echo raw input.
    const path = request.path.toLowerCase();
    if (path !== '/demo-requests' && !path.startsWith('/demo-requests/')) {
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
