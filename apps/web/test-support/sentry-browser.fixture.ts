import { onRouterTransitionStart } from "../src/instrumentation-client";
import { telemetryConfig } from "../src/lib/telemetry/config";
import type { ErrorBoundary } from "../src/lib/telemetry/sentry-options";

const errors = { Error, TypeError, RangeError };

Object.assign(window, {
  onRouterTransitionStart,
  captureBoundary(boundary: ErrorBoundary, type: keyof typeof errors, message: string) {
    const error = new errors[type](message);
    if (!telemetryConfig().sentry) return Promise.resolve();
    return import("../src/lib/telemetry/sentry-browser").then(({ captureBoundaryError }) => captureBoundaryError(error, boundary));
  },
  scheduleThrow(name: string, message: string) {
    return import("./sentry-throw.fixture").then(({ scheduleThrow }) => scheduleThrow(name, message));
  },
});
