import type { Instrumentation } from "next";
import { telemetryConfig } from "./lib/telemetry/config";

export async function register() {
  if (!telemetryConfig().sentry) return;
  if (process.env.NEXT_RUNTIME === "nodejs" || process.env.NEXT_RUNTIME === "edge") {
    try {
      const Sentry = await import("@sentry/nextjs");
      const { sentryOptions } = await import("./lib/telemetry/sentry-options");
      Sentry.init({ ...sentryOptions(), defaultIntegrations: false });
    } catch {}
  }
}

export const onRequestError: Instrumentation.onRequestError = async (...args) => {
  if (!telemetryConfig().sentry) return;
  try {
    const Sentry = await import("@sentry/nextjs");
    await Sentry.captureRequestError(...args);
  } catch {}
};
