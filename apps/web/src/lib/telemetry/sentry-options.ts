import type { BrowserOptions, ErrorEvent, EventHint } from "@sentry/nextjs";

type StreamedSpanJSON = Parameters<NonNullable<BrowserOptions["beforeSendSpan"]>>[0];
import { telemetryConfig } from "./config.ts";

const errorTypes = new Set(["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "AggregateError"]);
const debugIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const traceIdPattern = /^[a-f0-9]{32}$/;
const spanIdPattern = /^[a-f0-9]{16}$/;

export const routeTemplates = [
  "/", "/admin", "/admin/applications", "/admin/applications/[applicationId]", "/admin/organizations",
  "/admin/organizations/new", "/admin/organizations/[organizationId]",
  "/admin/organizations/[organizationId]/import", "/admin/organizations/[organizationId]/import/file",
  "/admin/plans", "/api/profile-photos/me",
  "/api/profile-photos/members/[memberId]", "/api/profile-photos/organization", "/api/profile-photos/staff/[staffMembershipId]", "/api/session/activity", "/auth/callback", "/free-trial", "/free-trial/submit",
  "/dashboard/schedule", "/dashboard/gym/departures", "/dashboard", "/dashboard/announcements", "/dashboard/caisse", "/dashboard/cash-sessions", "/dashboard/closures", "/dashboard/receipts", "/dashboard/deadlines", "/dashboard/deadlines/checkout-read", "/dashboard/deadlines/export", "/dashboard/deadlines/last-reminder", "/dashboard/deadlines/message-check", "/dashboard/deadlines/message-texts", "/dashboard/deadlines/reminder-queue", "/dashboard/deadlines/reminder-state", "/dashboard/history", "/dashboard/report", "/dashboard/report/list", "/dashboard/report/file",
  "/dashboard/member-search", "/dashboard/members", "/dashboard/members/auto-archive", "/dashboard/members/new", "/dashboard/members/payments-read", "/dashboard/members/register", "/dashboard/members/[memberId]",
  "/dashboard/members/[memberId]/edit", "/dashboard/members/import", "/dashboard/members/import/inspect", "/dashboard/members/import/template",
  "/dashboard/members/import/drafts", "/dashboard/members/import/drafts/[draftId]", "/dashboard/members/import/drafts/[draftId]/rows/[rowNumber]",
  "/dashboard/members/import/drafts/[draftId]/selection", "/dashboard/members/import/drafts/[draftId]/save", "/dashboard/members/import/drafts/[draftId]/cancel",
  "/dashboard/members/import/drafts/[draftId]/import", "/dashboard/members/import/drafts/[draftId]/continue",
  "/dashboard/members/import/drafts/[draftId]/result", "/dashboard/members/import/drafts/[draftId]/refused.csv",
  "/dashboard/members/import/drafts/[draftId]/undo", "/dashboard/members/import/drafts/[draftId]/undo-preview",
  "/dashboard/memberships", "/dashboard/memberships/new",
  "/dashboard/memberships/member-search", "/dashboard/memberships/[membershipId]", "/dashboard/memberships/[membershipId]/edit", "/dashboard/messages",
  "/dashboard/payments", "/dashboard/payments/collector-search", "/dashboard/payments/correction-read", "/dashboard/plans", "/dashboard/plans/new",
  "/dashboard/plans/[planId]", "/dashboard/plans/[planId]/edit", "/dashboard/promotions", "/dashboard/roles", "/dashboard/roles/new",
  "/dashboard/roles/[roleId]", "/dashboard/sites", "/dashboard/staff", "/dashboard/staff/[staffMembershipId]", "/dashboard/fees", "/dashboard/gym", "/dashboard/gym/export", "/dashboard/subscription",
  "/invite", "/invite/accept", "/invite/account", "/invite/account/eligibility", "/invite/resolve", "/login", "/logout",
  "/no-access", "/no-sites", "/onboarding/first-site", "/select-organization", "/signup", "/start",
  "/forgot-password", "/forgot-password/submit", "/reset-password", "/reset-password/submit",
] as const;

const knownRouteNames = new Set<string>([...routeTemplates, "unknown_route", "external_request"]);
const compiledRoutes = routeTemplates.map((template) => template.split("/").slice(1))
  .sort((a, b) => a.length - b.length || dynamicRank(a) - dynamicRank(b));

function dynamicRank(segments: string[]) {
  return segments.reduce((rank, segment, index) => segment.startsWith("[") ? rank + 2 ** (segments.length - index) : rank, 0);
}

function safeOrigin(appOrigin: string | undefined) {
  if (appOrigin === undefined) return "https://app.invalid";
  try {
    const { origin } = new URL(appOrigin);
    return origin === "null" ? undefined : origin;
  } catch {
    return undefined;
  }
}

function decodedSegments(path: string) {
  try { return path.split("/").slice(1).map((segment) => decodeURIComponent(segment)); }
  catch { return undefined; }
}

export function routeTemplate(input: string | undefined, appOrigin?: string, currentHref?: string): string {
  if (!input) return "unknown_route";
  if (knownRouteNames.has(input)) return input;
  const origin = safeOrigin(appOrigin);
  if (!origin) return "unknown_route";
  let url: URL;
  try { url = new URL(input, currentHref && new URL(currentHref).origin === origin ? currentHref : origin); }
  catch { return "unknown_route"; }
  if (url.origin !== origin) return "external_request";
  const { pathname } = url;
  let pathEnd = pathname.length;
  if (pathEnd > 1) {
    while (pathEnd > 0 && pathname[pathEnd - 1] === "/") pathEnd--;
  }
  const segments = decodedSegments(pathname.slice(0, pathEnd));
  if (!segments) return "unknown_route";
  const match = compiledRoutes.find((route) => route.length === segments.length &&
    route.every((part, index) => part.startsWith("[") ? segments[index] !== "" : part === segments[index]));
  return match ? `/${match.join("/")}` : "unknown_route";
}

type ErrorClass = "hydration" | "chunk_load" | "network" | "render" | "runtime" | "unknown";
const errorBoundaries = new Set(["global", "root", "dashboard", "admin"]);
export type ErrorBoundary = "global" | "root" | "dashboard" | "admin";

export function classifyError(type: string | undefined, message: string | undefined, rendered: boolean): ErrorClass {
  const text = message ?? "";
  if (/Minified React error #(?:418|419|422|423|425)\b|hydrat(?:ion|ing)|server[- ]rendered (?:HTML|text)/i.test(text)) return "hydration";
  if (type === "ChunkLoadError" || /Loading (?:CSS )?chunk \S+ failed|dynamically imported module|Importing a module script failed/i.test(text)) return "chunk_load";
  if (/^(?:Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?|Network request failed)$/i.test(text)) return "network";
  if (rendered || /Minified React error #\d+/.test(text)) return "render";
  if (type || text) return "runtime";
  return "unknown";
}

function viewportBucket() {
  return typeof window === "undefined" || typeof window.innerWidth !== "number" ? undefined : window.innerWidth < 768 ? "mobile" : "desktop";
}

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
  const tagged = event.tags?.error_boundary;
  const boundary = typeof tagged === "string" && errorBoundaries.has(tagged) ? tagged : "unhandled";
  const nextjs = event.contexts?.nextjs;
  const requestPath = typeof nextjs?.request_path === "string" ? nextjs.request_path : undefined;
  const browser = event.platform === "javascript" && typeof location !== "undefined";
  const primary = event.exception.values[event.exception.values.length - 1];
  const errorClass = classifyError(primary.type, primary.value, boundary !== "unhandled" || nextjs?.route_type === "render");
  const viewport = browser ? viewportBucket() : undefined;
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
  const trace = event.contexts?.trace;
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: event.platform === "javascript" ? "javascript" : "node",
    release: config.release,
    environment: config.environment,
    exception: { values },
    tags: {
      error_class: errorClass,
      route_template: routeTemplate(requestPath ?? (browser ? location.href : undefined), browser ? location.origin : undefined),
      error_boundary: boundary,
      ...viewport && { viewport_bucket: viewport },
    },
    contexts: trace && traceIdPattern.test(trace.trace_id ?? "") && spanIdPattern.test(trace.span_id ?? "")
      ? { trace: { trace_id: trace.trace_id, span_id: trace.span_id } }
      : undefined,
    debug_meta: images.length ? { images } : undefined,
  };
}

const httpMethods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const segmentOps = new Set(["pageload", "navigation"]);
const safeStringAttributes = new Set([
  "sentry.op", "sentry.origin", "sentry.source", "sentry.segment.name.source", "sentry.release", "sentry.environment",
  "sentry.sdk.name", "sentry.sdk.version", "sentry.segment.id", "sentry.pageload.span_id",
  "sentry.idle_span_finish_reason", "sentry.trace_lifecycle", "http.request.method",
  "http.response_delivery_type", "browser.navigation.type", "browser.paint.type",
  "browser.web_vital.inp.interaction_type", "network.protocol.name", "network.protocol.version",
  "network.connection.effective_type", "resource.render_blocking_status",
]);
const navigationTypes = new Set([
  "navigate", "reload", "back_forward", "prerender", "router.push", "router.replace", "router.traverse",
  "router.back", "router.forward", "browser.popstate",
]);
const statusMessages = new Set([
  "ok", "cancelled", "unknown", "unknown_error", "invalid_argument", "deadline_exceeded", "not_found", "already_exists",
  "permission_denied", "resource_exhausted", "failed_precondition", "aborted", "out_of_range", "unimplemented",
  "internal_error", "unavailable", "data_loss", "unauthenticated",
]);
const strictStringAttributes = new Map<string, (value: string) => boolean>([
  ["sentry.previous_trace", (value) => /^[0-9a-f]{32}-[0-9a-f]{16}-[01]$/.test(value)],
  ["navigation.type", (value) => navigationTypes.has(value)],
  ["sentry.status.message", (value) => statusMessages.has(value)],
]);
const safeNumericAttribute = /^(?:sentry\.(?:sample_rate|exclusive_time)|browser\.web_vital\.(?:lcp|cls|inp|fcp|fp|ttfb)\.(?:value|size|load_time|render_time|request_time)|browser\.performance\.(?:time_origin|navigation\.activation_start)|network\.connection\.rtt|http\.response\.(?:status_code|size|body\.size|body\.decoded_size)|http\.request\.[a-z_]+)$/;
const safeBooleanAttributes = new Set(["http.request.same_origin", "http.request.prefetch"]);
const segmentNameAttributes = new Set(["sentry.segment.name", "sentry.transaction", "url.template"]);

function spanOp(span: StreamedSpanJSON) {
  const op = span.attributes["sentry.op"];
  return typeof op === "string" && /^[a-z][a-z0-9._-]{0,63}$/.test(op) ? op : "default";
}

function scrubSpanName(span: StreamedSpanJSON, op: string, appOrigin: string | undefined, currentHref: string | undefined) {
  if (segmentOps.has(op)) return knownRouteNames.has(span.name) ? span.name : "unknown_route";
  if (op === "http.client") {
    const method = span.attributes["http.request.method"];
    const url = span.attributes["url.full"];
    return typeof method === "string" && httpMethods.has(method) ? `${method} ${routeTemplate(typeof url === "string" ? url : undefined, appOrigin, currentHref)}` : "unknown_request";
  }
  return op;
}

function minimalSpan(span: StreamedSpanJSON): StreamedSpanJSON {
  const field = <K extends keyof StreamedSpanJSON>(key: K) => {
    try { return span[key]; } catch { return undefined; }
  };
  const id = (value: unknown, pattern: RegExp) => typeof value === "string" && pattern.test(value) ? value : undefined;
  const time = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : 0;
  const parentSpanId = id(field("parent_span_id"), spanIdPattern);
  return {
    trace_id: id(field("trace_id"), traceIdPattern) ?? "0".repeat(32),
    span_id: id(field("span_id"), spanIdPattern) ?? "0".repeat(16),
    ...parentSpanId && { parent_span_id: parentSpanId },
    name: "unknown_span",
    start_timestamp: time(field("start_timestamp")),
    end_timestamp: time(field("end_timestamp")),
    status: field("status") === "error" ? "error" : "ok",
    is_segment: field("is_segment") === true,
    attributes: {},
  };
}

export function scrubSpan(span: StreamedSpanJSON): StreamedSpanJSON {
  try {
    return scrubSpanFields(span);
  } catch {
    return minimalSpan(span);
  }
}

function scrubSpanFields(span: StreamedSpanJSON): StreamedSpanJSON {
  const appOrigin = typeof location === "undefined" ? undefined : location.origin;
  const currentHref = typeof location === "undefined" ? undefined : location.href;
  const op = spanOp(span);
  const attributes: Record<string, unknown> = {};
  for (const [key, raw] of Object.entries(span.attributes)) {
    const value = raw && typeof raw === "object" && "value" in raw ? raw.value : raw;
    if (segmentNameAttributes.has(key)) {
      if (typeof value === "string") attributes[key] = knownRouteNames.has(value) ? value : "unknown_route";
    } else if (typeof value === "number" && Number.isFinite(value) && safeNumericAttribute.test(key)) attributes[key] = value;
    else if (typeof value === "boolean" && safeBooleanAttributes.has(key)) attributes[key] = value;
    else if (typeof value === "string" && strictStringAttributes.has(key)) {
      if (strictStringAttributes.get(key)?.(value)) attributes[key] = value;
    } else if (typeof value === "string" && safeStringAttributes.has(key) && /^[\w.-]{0,64}$/.test(value)) attributes[key] = value;
  }
  return {
    trace_id: traceIdPattern.test(span.trace_id) ? span.trace_id : "0".repeat(32),
    span_id: spanIdPattern.test(span.span_id) ? span.span_id : "0".repeat(16),
    ...span.parent_span_id && spanIdPattern.test(span.parent_span_id) && { parent_span_id: span.parent_span_id },
    name: scrubSpanName(span, op, appOrigin, currentHref),
    start_timestamp: span.start_timestamp,
    end_timestamp: span.end_timestamp,
    status: span.status === "error" ? "error" : "ok",
    is_segment: span.is_segment,
    attributes,
  };
}

const dataCollection: NonNullable<BrowserOptions["dataCollection"]> = {
  userInfo: false,
  cookies: false,
  httpHeaders: false,
  httpBodies: [],
  urlQueryParams: false,
  graphQL: { document: false, variables: false },
  genAI: { inputs: false, outputs: false },
  mcp: { inputs: false, outputs: false },
  databaseQueryData: false,
  queues: false,
  stackFrameVariables: false,
  frameContextLines: 0,
};

export function sentryOptions() {
  const config = telemetryConfig();
  return {
    dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
    enabled: config.sentry,
    release: config.release,
    environment: config.environment,
    dataCollection,
    sendClientReports: false,
    transportOptions: { fetchOptions: { referrerPolicy: "no-referrer" as const } },
    tracePropagationTargets: [],
    enableOpenTelemetrySetup: false,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    beforeSend: scrubError,
    beforeSendLog: () => null,
    beforeSendMetric: () => null,
    beforeBreadcrumb: () => null,
  };
}

export function serverSentryOptions() {
  Reflect.deleteProperty(process.env, "SENTRY_TRACES_SAMPLE_RATE");
  return { ...sentryOptions(), defaultIntegrations: false as const };
}
