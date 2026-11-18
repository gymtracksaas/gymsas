import type { ErrorEvent, EventHint } from "@sentry/nextjs";
import { telemetryConfig } from "./config.ts";

const errorTypes = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "AggregateError"]);
const debugIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

export function scrubBrowserError(event: ErrorEvent, hint: EventHint): ErrorEvent | null {
  const error = hint.originalException;
  if (error && typeof error === "object" && "digest" in error && typeof error.digest === "string" && error.digest.length > 0) return null;
  return scrubError(event);
}

export function scrubError(event: ErrorEvent): ErrorEvent | null {
  if (event.type !== undefined || !event.exception?.values?.length) return null;
  const config = telemetryConfig();
  const buildFiles = new Map<string, { filename: string; debugId: string }>();
  for (const image of event.debug_meta?.images ?? []) {
    if (image.type !== "sourcemap" || !image.code_file || typeof image.debug_id !== "string" || !debugIdPattern.test(image.debug_id)) continue;
    const debugId = image.debug_id.toLowerCase();
    buildFiles.set(image.code_file.split(/[?#]/, 1)[0], { filename: `app:///sentry/${debugId}.js`, debugId });
  }
  const frameFilenames = new Set<string>();
  const values = event.exception.values.map((exception) => ({
    type: errorTypes.has(exception.type ?? "") ? exception.type : "Error",
    value: "Application error (details withheld)",
    mechanism: { type: "generic", handled: exception.mechanism?.handled ?? false },
    stacktrace: exception.stacktrace ? {
      frames: exception.stacktrace.frames?.map((frame) => {
        const filename = frame.filename ? buildFiles.get(frame.filename.split(/[?#]/, 1)[0])?.filename : undefined;
        if (filename) frameFilenames.add(filename);
        return { filename, lineno: frame.lineno, colno: frame.colno, in_app: frame.in_app };
      }),
    } : undefined,
  }));
  const images = [...buildFiles.values()].flatMap(({ filename, debugId }) => {
    return frameFilenames.has(filename)
      ? [{ type: "sourcemap" as const, code_file: filename, debug_id: debugId }]
      : [];
  });
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: event.platform === "javascript" ? "javascript" : "node",
    release: config.release,
    environment: config.environment,
    exception: { values },
    debug_meta: images.length ? { images } : undefined,
  };
}

export function sentryOptions() {
  const config = telemetryConfig();
  return {
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    enabled: config.sentry,
    release: config.release,
    environment: config.environment,
    sendDefaultPii: false,
    sendClientReports: false,
    transportOptions: { fetchOptions: { referrerPolicy: "no-referrer" as const } },
    tracesSampleRate: 0,
    tracePropagationTargets: [],
    enableOpenTelemetrySetup: false,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    enableLogs: false,
    enableMetrics: false,
    beforeSend: scrubError,
    beforeBreadcrumb: () => null,
  };
}
