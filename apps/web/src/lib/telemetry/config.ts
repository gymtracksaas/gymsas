import { tracesSampleRate, validRelease } from "./policy.ts";

export function telemetryConfig() {
  const release = validRelease(process.env.NEXT_PUBLIC_TELEMETRY_RELEASE);
  const environment = process.env.NEXT_PUBLIC_TELEMETRY_ENVIRONMENT;
  const allowed = process.env.NEXT_PUBLIC_TELEMETRY_ALLOWED === "true" &&
    (environment === "development" || environment === "preproduction" || environment === "production") && release !== null;
  const sentry = allowed && process.env.NEXT_PUBLIC_SENTRY_ENABLED === "true" &&
    /^https:\/\/[a-f0-9]+@o[0-9]+\.ingest\.de\.sentry\.io\/[0-9]+$/.test(process.env.NEXT_PUBLIC_SENTRY_DSN ?? "");
  return {
    allowed,
    release: release ?? undefined,
    environment,
    analytics: allowed && process.env.NEXT_PUBLIC_POSTHOG_ENABLED === "true" &&
      /^phc_[A-Za-z0-9]+$/.test(process.env.NEXT_PUBLIC_POSTHOG_KEY ?? "") &&
      process.env.NEXT_PUBLIC_POSTHOG_HOST === "https://eu.i.posthog.com",
    sentry,
    tracesSampleRate: tracesSampleRate(sentry, environment, process.env.NEXT_PUBLIC_SENTRY_TRACING_ENABLED, process.env.NEXT_PUBLIC_SENTRY_TRACES_SAMPLE_RATE),
  };
}
