import {
  Catch,
  HttpException,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Response } from 'express';

import { DemoRequestError } from './demo-requests.contract.js';

export const DEMO_REQUEST_CACHE_CONTROL = 'no-store';

/**
 * Translate every failure on the public route to the documented, fixed error
 * vocabulary. Provider, SQL, body-parser and stack details are discarded, and
 * the response is always uncached. A failure can never be rendered as success.
 */
@Catch()
export class DemoRequestExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    response.setHeader('Cache-Control', DEMO_REQUEST_CACHE_CONTROL);

    const error = translateDemoRequestError(exception);
    if (error.code === 'RATE_LIMITED' && error.body.retryAfterSeconds !== undefined) {
      response.setHeader('Retry-After', String(error.body.retryAfterSeconds));
    }
    response.status(error.status).json(error.body);
  }
}

export function translateDemoRequestError(exception: unknown): DemoRequestError {
  if (exception instanceof DemoRequestError) return exception;

  // Express body-parser failures happen before the route handler and are not
  // HttpExceptions. Their default message can echo raw input, so they are
  // mapped here to fixed codes instead of being forwarded.
  const candidate = exception as { type?: unknown; status?: unknown } | null;
  if (candidate && typeof candidate === 'object') {
    if (candidate.type === 'entity.parse.failed') {
      return new DemoRequestError('VALIDATION_ERROR');
    }
    if (candidate.type === 'entity.too.large') {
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
