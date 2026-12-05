import { telemetryConfig } from "./lib/telemetry/config";
import { sentryOptions, scrubBrowserError } from "./lib/telemetry/sentry-options";

if (telemetryConfig().sentry) {
  void import("@sentry/nextjs").then(Sentry => {
    Sentry.init({
      ...sentryOptions(),
      beforeSend: scrubBrowserError,
      defaultIntegrations: false,
      integrations: [Sentry.globalHandlersIntegration(), Sentry.browserApiErrorsIntegration(), Sentry.linkedErrorsIntegration(), Sentry.dedupeIntegration()],
    });
  }).catch(() => {});
}
