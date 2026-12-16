import {
  browserApiErrorsIntegration,
  browserTracingIntegration,
  captureException,
  captureRouterTransitionStart,
  dedupeIntegration,
  globalHandlersIntegration,
  init,
  linkedErrorsIntegration,
} from "@sentry/nextjs";
import { telemetryConfig } from "./config.ts";
import { routeTemplate, scrubBrowserError, scrubSpan, sentryOptions, type ErrorBoundary } from "./sentry-options.ts";

let pendingHref: string | undefined;
let routerHandler: ((href: string, navigationType: string) => void) | undefined | null = null;

export function captureBoundaryError(error: unknown, boundary: ErrorBoundary) {
  initBrowserSentry();
  captureException(error, { tags: { error_boundary: boundary } });
}

function routerTransitionStart(href: string, navigationType: string) {
  pendingHref = href;
  try { captureRouterTransitionStart(href, navigationType); }
  finally { pendingHref = undefined; }
}

function tracingOptions(tracesSampleRate: number) {
  return {
    tracesSampleRate,
    ignoreSpans: [{ op: "http.client", attributes: { "url.full": /\/(?:health|healthz|ready|readiness|liveness|__nextjs_[\w-]*)(?:[/?#]|$)/ } }],
    beforeSendSpan: scrubSpan,
  };
}

export function initBrowserSentry() {
  if (routerHandler !== null) return routerHandler;
  const rate = telemetryConfig().tracesSampleRate;
  const integrations = [globalHandlersIntegration(), browserApiErrorsIntegration(), linkedErrorsIntegration(), dedupeIntegration()];
  const tracing = rate === null ? [] : [browserTracingIntegration({
    enableLongTask: false,
    enableLongAnimationFrame: false,
    beforeStartSpan: (options) => {
      const name = routeTemplate(pendingHref ?? location.href, location.origin, location.href);
      return { ...options, name, attributes: { ...options.attributes, "url.template": name, "sentry.source": "route" } };
    },
  })];
  init({
    ...sentryOptions(),
    beforeSend: scrubBrowserError,
    defaultIntegrations: false,
    integrations: [...integrations, ...tracing],
    ...rate !== null && tracingOptions(rate),
  });
  routerHandler = rate === null ? undefined : routerTransitionStart;
  return routerHandler;
}
