import type { Instrumentation } from "next";
import { telemetryConfig } from "./lib/telemetry/config";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { logRuntimeVersions } = await import("./lib/telemetry/runtime-versions");
    logRuntimeVersions();
  }
  if (process.env.NEXT_RUNTIME === "nodejs" && (process.env.GYMTRACK_TRACE_SIGNING_KEY?.trim().length ?? 0) >= 32) {
    const { subscribeWebTimings } = await import("./lib/telemetry/web-timings");
    subscribeWebTimings();
  }
  if (!telemetryConfig().sentry) return;
  if (process.env.NEXT_RUNTIME === "nodejs" || process.env.NEXT_RUNTIME === "edge") {
    try {
      const Sentry = await import("@sentry/nextjs");
      const { serverSentryOptions } = await import("./lib/telemetry/sentry-options");
      Sentry.init(serverSentryOptions());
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
