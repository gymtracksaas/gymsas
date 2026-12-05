import {
  browserApiErrorsIntegration,
  captureException,
  dedupeIntegration,
  globalHandlersIntegration,
  init,
  linkedErrorsIntegration,
} from "@sentry/nextjs";
import { scrubBrowserError, sentryOptions } from "./sentry-options.ts";

export { captureException };

export function initBrowserSentry() {
  init({
    ...sentryOptions(),
    beforeSend: scrubBrowserError,
    defaultIntegrations: false,
    integrations: [globalHandlersIntegration(), browserApiErrorsIntegration(), linkedErrorsIntegration(), dedupeIntegration()],
  });
}
