import {
  getActiveTelemetryRuntime,
  isRequestErrorReported,
  markRequestErrorReported,
} from './telemetry.runtime.js';
import { httpMethodFor, routeTemplateFor } from './telemetry.request.js';
import type { RequestRouteShape } from './telemetry.request.js';

export type FilterUnexpectedErrorReport = {
  request: (RequestRouteShape & { method?: string }) | undefined;
  status: number;
  errorCategory: string;
  errorCode?: string;
};

export function reportFilterUnexpectedError(
  input: FilterUnexpectedErrorReport,
): void {
  if (input.status < 500) return;
  if (input.request && isRequestErrorReported(input.request)) return;
  try {
    if (input.request) markRequestErrorReported(input.request);
    getActiveTelemetryRuntime()?.reportUnexpectedError({
      route: input.request ? routeTemplateFor(input.request) : 'unmatched',
      method: httpMethodFor(input.request?.method),
      status: input.status,
      errorCategory: input.errorCategory,
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
    });
  } catch {}
}