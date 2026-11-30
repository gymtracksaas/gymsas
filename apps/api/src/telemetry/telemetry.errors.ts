import { HttpException } from '@nestjs/common';

import {
  getActiveTelemetryRuntime,
  isRequestErrorReported,
  markRequestErrorReported,
} from './telemetry.runtime.js';
import { httpMethodFor, routeTemplateFor } from './telemetry.request.js';
import type { RequestRouteShape } from './telemetry.request.js';

export type SanitizedExceptionMetadata = {
  errorName: string;
  pgCode?: string;
};

export type FilterUnexpectedErrorReport = {
  request: (RequestRouteShape & { method?: string }) | undefined;
  status: number;
  errorCategory: string;
  errorCode?: string;
  exception?: unknown;
};

const allowlistedErrorCodes = new Set([
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
  'UNEXPECTED_ERROR',
]);

const allowlistedErrorNames = new Set([
  'CustomerDomainError',
  'DemoRequestError',
  'HttpException',
  'PostgresError',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'ReferenceError',
  'URIError',
  'EvalError',
  'Error',
]);

const recognizedDriverCodes = new Set([
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EMAXCONNSESSION',
  'EPIPE',
  'ECONNRESET',
  'ENOTFOUND',
]);

const sqlStatePattern = /^[0-9A-Z]{5}$/;

const translatedMetadata = new WeakMap<object, SanitizedExceptionMetadata>();

export function attachSanitizedErrorMetadata(
  target: object,
  source: unknown,
): void {
  try {
    translatedMetadata.set(target, classifyUnexpectedException(source));
  } catch {}
}

export function extractRecognizedPgCode(exception: unknown): string | undefined {
  const seen = new Set<unknown>();
  const queue: unknown[] = [exception];
  let visited = 0;

  while (queue.length > 0 && visited < 32) {
    const current = queue.shift();
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    visited += 1;

    const stored = translatedMetadata.get(current);
    if (stored?.pgCode) return stored.pgCode;

    const candidate = current as {
      code?: unknown;
      cause?: unknown;
      errors?: unknown;
    };
    if (
      typeof candidate.code === 'string' &&
      (sqlStatePattern.test(candidate.code) ||
        recognizedDriverCodes.has(candidate.code))
    ) {
      return candidate.code;
    }
    if (candidate.cause !== undefined) queue.push(candidate.cause);
    if (Array.isArray(candidate.errors)) {
      const errors: unknown[] = candidate.errors;
      for (const error of errors) queue.push(error);
    }
  }
  return undefined;
}

export function classifyUnexpectedException(
  exception: unknown,
): SanitizedExceptionMetadata {
  if (exception && typeof exception === 'object') {
    const stored = translatedMetadata.get(exception);
    if (stored) return stored;
  }

  const pgCode = extractRecognizedPgCode(exception);
  if (pgCode) {
    return { errorName: 'PostgresError', pgCode };
  }

  if (exception instanceof HttpException) {
    const ctorName = exception.constructor?.name;
    const errorName =
      typeof ctorName === 'string' && allowlistedErrorNames.has(ctorName)
        ? ctorName
        : 'HttpException';
    return { errorName };
  }

  if (exception instanceof Error) {
    const candidateName = exception.name || exception.constructor?.name;
    const errorName =
      typeof candidateName === 'string' && allowlistedErrorNames.has(candidateName)
        ? candidateName
        : 'Error';
    return { errorName };
  }

  return { errorName: 'UnknownError' };
}

function sanitizeErrorCode(code: string | undefined): string | undefined {
  if (!code) return undefined;
  return allowlistedErrorCodes.has(code) ? code : undefined;
}

export function reportFilterUnexpectedError(
  input: FilterUnexpectedErrorReport,
): void {
  if (input.status < 500) return;
  if (input.request && isRequestErrorReported(input.request)) return;
  try {
    const runtime = getActiveTelemetryRuntime();
    if (!runtime) return;
    const classified =
      input.exception !== undefined
        ? classifyUnexpectedException(input.exception)
        : undefined;
    const errorCode = sanitizeErrorCode(input.errorCode);
    runtime.reportUnexpectedError({
      route: input.request ? routeTemplateFor(input.request) : 'unmatched',
      method: httpMethodFor(input.request?.method),
      status: input.status,
      errorCategory: input.errorCategory,
      ...(errorCode ? { errorCode } : {}),
      ...(classified?.errorName ? { errorName: classified.errorName } : {}),
      ...(classified?.pgCode ? { pgCode: classified.pgCode } : {}),
    });
    if (input.request) markRequestErrorReported(input.request);
  } catch {}
}
