/**
 * Canonical authenticated server → Gymtrack (NestJS) transport.
 *
 * This is the ONLY place in the web app that constructs the outbound
 * `Authorization` header, reads `NEXT_PUBLIC_API_URL`, or reads the
 * server-only `GYMTRACK_API_PROTECTION_BYPASS_SECRET`. Every other module
 * (me-context, the invitation bridge, and later the Admin endpoints) must go
 * through `requestGymtrackApi()` / `tryRequestGymtrackApi()`.
 *
 * Server-only by construction: this module carries the native `server-only`
 * marker, so the Next compiler rejects every Client Component that reaches
 * it — directly, through a relative path or through a wrapper module — while
 * Server Components and Server Action references stay valid.
 * `GYMTRACK_API_PROTECTION_BYPASS_SECRET` is a non-`NEXT_PUBLIC_` variable,
 * so it is stripped from every client bundle. Browser code must call a Route
 * Handler / Server Action relay instead.
 *
 * SECURITY INVARIANTS (asserted by server-api.test.mjs):
 * - never logs anything (no bearer token, no bypass secret, no request body,
 *   no invitation token, no URL query);
 * - never copies a request body, an `Authorization` value or a secret into an
 *   error — `GymtrackApiError` carries only a status, a failure kind and a
 *   sanitized application error code;
 * - the API URL is never given query parameters by callers, so an invitation
 *   token can only travel in a request body.
 */

import "server-only";

import { createHmac, randomBytes } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import { cache } from "react";

import type { VerifiedAuth } from "./auth.ts";

/** `fetch` seam. Tests inject a stub so no test ever touches the network. */
export type GymtrackApiFetcher = (input: string, init: RequestInit) => Promise<Response>;

/** Server-only Vercel deployment-protection bypass header. */
export const VERCEL_PROTECTION_BYPASS_HEADER = "x-vercel-protection-bypass";

/**
 * Synthetic transport codes. These are never upstream application codes; they
 * describe a local transport condition that has no HTTP response (or an
 * unusable one).
 */
export const API_URL_UNCONFIGURED_CODE = "API_URL_UNCONFIGURED";
export const MALFORMED_RESPONSE_CODE = "MALFORMED_RESPONSE";
export const NETWORK_FAILURE_CODE = "NETWORK_FAILURE";
export const REQUEST_CANCELLED_CODE = "REQUEST_CANCELLED";
export const NO_SESSION_CODE = "NO_SESSION";

/** Status used when the API base URL is missing from the runtime config. */
const UNCONFIGURED_STATUS = 503;
/** Status used when no verified Supabase session exists for the request. */
export const UNAUTHENTICATED_STATUS = 401;
/** Status used when the transport itself produced no HTTP response at all. */
const NO_RESPONSE_STATUS = 0;
/** Status used when the API answered but the payload was unusable. */
const MALFORMED_RESPONSE_STATUS = 502;

/** Upstream application error codes this web layer branches on. */
/** The only path the public (identity-free) transport may call. */
export const PUBLIC_DEMO_REQUEST_PATH = "/demo-requests";
export const PUBLIC_INVITATION_ACCOUNT_PATH = "/staff-invitations/account-eligibility";
export const PUBLIC_PASSWORD_RECOVERY_PATH = "/password-recovery";
export const PUBLIC_PASSWORD_RECOVERY_COMPLETE_PATH = "/password-recovery/complete";
const PUBLIC_PATHS: ReadonlySet<string> = new Set([
  PUBLIC_DEMO_REQUEST_PATH,
  PUBLIC_INVITATION_ACCOUNT_PATH,
  PUBLIC_PASSWORD_RECOVERY_PATH,
  PUBLIC_PASSWORD_RECOVERY_COMPLETE_PATH,
]);

export type GymtrackApiFailureKind =
  /** No verified Supabase session, or the API answered 401. */
  | "unauthenticated"
  /** The runtime is missing `NEXT_PUBLIC_API_URL`. */
  | "unconfigured"
  /** Locally rejected request input before dispatch. */
  | "validation"
  /** Network failure, 5xx, any other non-OK status, or a malformed payload. */
  | "unavailable";

export interface GymtrackApiErrorOptions {
  status: number;
  code?: string;
}

/**
 * Transport failure carrying a preserved HTTP status and, when the API
 * supplied one, a sanitized application error code.
 *
 * The message is always a fixed, secret-free string. Nothing derived from the
 * request (body, token, `Authorization`, bypass secret) is ever attached.
 */
export class GymtrackApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly kind: GymtrackApiFailureKind;

  constructor(
    kind: GymtrackApiFailureKind,
    message: string,
    options: GymtrackApiErrorOptions,
  ) {
    super(message);
    this.name = "GymtrackApiError";
    this.kind = kind;
    this.status = options.status;
    this.code = options.code;
  }
}

/** Narrow an unknown thrown value to a `GymtrackApiError`. */
function toGymtrackApiError(error: unknown): GymtrackApiError {
  if (error instanceof GymtrackApiError) return error;
  // Anything else (including a `fetch` rejection carrying the request) is
  // normalized without retaining its message.
  return new GymtrackApiError("unavailable", "Gymtrack API request failed.", {
    status: NO_RESPONSE_STATUS,
    code: NETWORK_FAILURE_CODE,
  });
}

/** Structural view of `getRequestAuth()` — keeps this module importable in tests. */
export interface GymtrackApiAuth {
  user: { id: string; email: string | null } | null;
  accessToken: string | null;
  failure?: "unavailable";
}

export type GymtrackApiAuthResolver = () => Promise<GymtrackApiAuth>;

export interface GymtrackApiRequestInit {
  /** Defaults to `GET`. */
  method?: string;
  /** JSON request body. Callers must never place secrets in a URL instead. */
  body?: unknown;
  binaryBody?: Uint8Array;
  binaryContentType?: string;
  maxBinaryBytes?: number;
  importFilename?: string;
  ifNoneMatch?: string;
  /** Feature-provided stable key for an idempotent mutation. */
  idempotencyKey?: string;
  /** Validated customer organization selection; never caller-controlled headers. */
  organizationId?: string;
  /** Defaults to the global `fetch`. */
  fetcher?: GymtrackApiFetcher;
  signal?: AbortSignal;
  /** Defaults to `getRequestAuth()` (request-scoped verified Supabase session). */
  resolveAuth?: GymtrackApiAuthResolver;
  workspaceProjection?: boolean;
  timeoutMs?: number;
}

const WORKSPACE_PROJECTION_HEADER = "x-gymtrack-workspace";
const WORKSPACE_PROJECTION_SELECTED = "selected";

export interface GymtrackApiSuccess<T> {
  ok: true;
  data: T;
  status: number;
  workspaceProjection?: boolean;
}

export interface GymtrackApiFailure {
  ok: false;
  error: GymtrackApiError;
}

export type GymtrackApiResult<T> = GymtrackApiSuccess<T> | GymtrackApiFailure;

export function buildApiHeaders(
  accessToken: string,
  bypassSecret?: string,
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
  };
  const normalizedBypassSecret = bypassSecret?.trim();
  if (normalizedBypassSecret) {
    headers[VERCEL_PROTECTION_BYPASS_HEADER] = normalizedBypassSecret;
  }
  return headers;
}

/** Backend codes are SCREAMING_SNAKE_CASE; anything else is dropped. */
const SAFE_CODE_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const renderTraceId = cache(() => randomBytes(16).toString("hex"));
const webSpans = channel("gymtrack.web.api");
const readCallers = new Map([
  ["me", "web.context"],
  ["dashboard-overview", "web.dashboard"],
  ["members", "web.members"],
  ["member-imports", "web.memberimports"],
  ["memberships", "web.memberships"],
  ["membership-plans", "web.plans"],
  ["membership-deadlines", "web.deadlines"],
  ["payments", "web.payments"],
  ["membership-periods", "web.payments"],
  ["staff", "web.staff"],
  ["staff-roles", "web.roles"],
  ["sites", "web.sites"],
  ["admin", "web.admin"],
  ["announcements", "web.announcements"],
  ["access-check", "web.accesscheck"],
  ["closures", "web.closures"],
  ["fees", "web.fees"],
  ["gym-details", "web.gymdetails"],
  ["history", "web.history"],
  ["message-texts", "web.messagetexts"],
  ["monthly-report", "web.monthlyreport"],
  ["notifications", "web.notifications"],
  ["offers", "web.offers"],
  ["owner", "web.owneronboarding"],
  ["profile-photos", "web.profilephotos"],
  ["receipts", "web.receipts"],
  ["session", "web.session"],
  ["setup-checklist", "web.setupchecklist"],
  ["staff-invitations", "web.invitations"],
  ["subscription", "web.subscription"],
]);

export const webRequestId = cache(async () => {
  try {
    const { headers } = await import("next/headers");
    const value = (await headers()).get("x-gymtrack-web-id");
    return value && UUID_PATTERN.test(value) ? value : undefined;
  } catch {
    return undefined;
  }
});

type ActionCallerRule = readonly [method: string, path: RegExp, caller: string];

const actionCallers: readonly ActionCallerRule[] = [
  ["POST", /^\/me\/password-change(?:\/resume)?$/, "web.credentials.change"],
  ["POST", /^\/staff-invitations\/resolve$/, "web.invitations.resolve"],
  ["POST", /^\/staff-invitations\/accept$/, "web.invitations.accept"],
  ["POST", /^\/owner\/onboarding\/first-site$/, "web.owneronboarding.create"],
  ["POST", /^\/members\/register-and-collect$/, "web.members.register"],
  ["POST", /^\/members\/archive-batch$/, "web.members.archivebatch"],
  ["POST", /^\/members\/limit-alert$/, "web.members.limitalert"],
  ["POST", /^\/members$/, "web.members.create"],
  ["PATCH", /^\/members\/[^/]+$/, "web.members.update"],
  ["POST", /^\/members\/[^/]+\/site$/, "web.members.move"],
  ["POST", /^\/members\/[^/]+\/archive$/, "web.members.archive"],
  ["POST", /^\/members\/[^/]+\/return$/, "web.members.restore"],
  ["POST", /^\/membership-deadlines\/[^/]+\/renewal$/, "web.deadlines.renew"],
  ["POST", /^\/membership-deadlines\/[^/]+\/reminders$/, "web.deadlines.remind"],
  ["POST", /^\/membership-deadlines\/[^/]+\/message-check$/, "web.deadlines.messagecheck"],
  ["POST", /^\/memberships\/record$/, "web.memberships.record"],
  ["PATCH", /^\/memberships\/[^/]+$/, "web.memberships.update"],
  ["POST", /^\/memberships\/[^/]+\/settlement$/, "web.memberships.settle"],
  ["POST", /^\/memberships\/[^/]+\/cancel-unpaid$/, "web.memberships.cancelunpaid"],
  ["POST", /^\/memberships\/[^/]+\/correct-import$/, "web.memberships.correctimport"],
  ["POST", /^\/memberships\/coverage-batch\/preview$/, "web.memberships.coveragebatchpreview"],
  ["POST", /^\/memberships\/coverage-batch$/, "web.memberships.coveragebatch"],
  ["POST", /^\/payments\/cash-code$/, "web.payments.setcode"],
  ["PATCH", /^\/payments\/cash-pin-policy$/, "web.payments.pinpolicy"],
  ["POST", /^\/payments$/, "web.payments.collect"],
  ["POST", /^\/payments\/fees$/, "web.payments.fees"],
  ["POST", /^\/payments\/insurance$/, "web.payments.insurance"],
  ["POST", /^\/payments\/[^/]+\/reversals$/, "web.payments.reverse"],
  ["POST", /^\/payments\/[^/]+\/returns$/, "web.payments.return"],
  ["POST", /^\/payments\/[^/]+\/replacements$/, "web.payments.replace"],
  ["POST", /^\/staff$/, "web.staff.create"],
  ["POST", /^\/staff\/[^/]+\/deactivate$/, "web.staff.deactivate"],
  ["POST", /^\/staff\/[^/]+\/assignment-edits$/, "web.staff.assignmentpreview"],
  ["POST", /^\/staff\/[^/]+\/assignment-edits\/confirm$/, "web.staff.assignmentupdate"],
  ["POST", /^\/staff\/[^/]+\/cash-pin\/reset$/, "web.staff.cashpinreset"],
  ["POST", /^\/staff-roles$/, "web.roles.create"],
  ["POST", /^\/staff-roles\/[^/]+\/permission-edits$/, "web.roles.preview"],
  ["POST", /^\/staff-roles\/[^/]+\/permission-edits\/confirm$/, "web.roles.update"],
  ["POST", /^\/sites$/, "web.sites.create"],
  ["PATCH", /^\/sites\/[^/]+$/, "web.sites.update"],
  ["POST", /^\/membership-plans$/, "web.plans.create"],
  ["PATCH", /^\/membership-plans\/[^/]+$/, "web.plans.update"],
  ["POST", /^\/announcements$/, "web.announcements.create"],
  ["POST", /^\/announcements\/[^/]+\/withdraw$/, "web.announcements.withdraw"],
  ["POST", /^\/announcements\/[^/]+\/read$/, "web.announcements.read"],
  ["POST", /^\/notifications\/read-all$/, "web.notifications.readall"],
  ["POST", /^\/notifications\/[^/]+\/read$/, "web.notifications.read"],
  ["POST", /^\/closures\/preview$/, "web.closures.preview"],
  ["POST", /^\/closures$/, "web.closures.create"],
  ["POST", /^\/closures\/[^/]+\/extend$/, "web.closures.extend"],
  ["POST", /^\/closures\/[^/]+\/undo$/, "web.closures.undo"],
  ["POST", /^\/fees$/, "web.fees.create"],
  ["PATCH", /^\/fees\/[^/]+$/, "web.fees.update"],
  ["POST", /^\/monthly-report\/file$/, "web.monthlyreport.download"],
  ["PATCH", /^\/gym-details$/, "web.gymdetails.update"],
  ["PATCH", /^\/gym-details\/insurance$/, "web.gymdetails.insurance"],
  ["PUT", /^\/message-texts\/[^/]+\/[^/]+$/, "web.messagetexts.update"],
  ["DELETE", /^\/message-texts\/[^/]+\/[^/]+$/, "web.messagetexts.delete"],
  ["POST", /^\/offers$/, "web.offers.create"],
  ["PUT", /^\/offers\/[^/]+$/, "web.offers.update"],
  ["PUT", /^\/offers\/[^/]+\/state$/, "web.offers.state"],
  ["DELETE", /^\/offers\/[^/]+$/, "web.offers.delete"],
  ["PATCH", /^\/setup-checklist$/, "web.setupchecklist.update"],
  ["PUT", /^\/profile-photos\/[^/]+(?:\/[^/]+)?$/, "web.profilephotos.save"],
  ["POST", /^\/profile-photos\/[^/]+(?:\/[^/]+)?$/, "web.profilephotos.save"],
  ["DELETE", /^\/profile-photos\/[^/]+(?:\/[^/]+)?$/, "web.profilephotos.delete"],
  ["POST", /^\/session\/activity$/, "web.session.activity"],
  ["POST", /^\/member-imports\/inspect$/, "web.memberimports.inspect"],
  ["POST", /^\/member-imports\/drafts$/, "web.memberimports.createdraft"],
  ["POST", /^\/member-imports\/drafts\/[^/]+\/save$/, "web.memberimports.save"],
  ["POST", /^\/member-imports\/drafts\/[^/]+\/cancel$/, "web.memberimports.cancel"],
  ["POST", /^\/member-imports\/drafts\/[^/]+\/import$/, "web.memberimports.confirm"],
  ["POST", /^\/member-imports\/drafts\/[^/]+\/continue$/, "web.memberimports.continue"],
  ["POST", /^\/member-imports\/drafts\/[^/]+\/undo$/, "web.memberimports.undo"],
  ["PATCH", /^\/member-imports\/drafts\/[^/]+\/rows\/[^/]+$/, "web.memberimports.patchrow"],
  ["PATCH", /^\/member-imports\/drafts\/[^/]+\/selection$/, "web.memberimports.select"],
  ["POST", /^\/admin(?:\/|$)/, "web.admin.write"],
  ["PATCH", /^\/admin(?:\/|$)/, "web.admin.write"],
  ["PUT", /^\/admin(?:\/|$)/, "web.admin.write"],
  ["DELETE", /^\/admin(?:\/|$)/, "web.admin.write"],
];

function callerForRequest(path: string, method: string): string | undefined {
  const normalizedMethod = method.toUpperCase();
  const resource = /^\/?(?:v1\/)?([^/?#]+)/.exec(path)?.[1];
  if (normalizedMethod === "GET") return readCallers.get(resource ?? "");
  const pathname = path.split(/[?#]/, 1)[0] ?? path;
  const normalizedPath = (pathname.startsWith("/") ? pathname : `/${pathname}`).replace(/^\/v1(?=\/|$)/, "");
  return actionCallers.find(([ruleMethod, pattern]) => ruleMethod === normalizedMethod && pattern.test(normalizedPath))?.[2] ?? "web.action";
}

async function startWebTrace(path: string, method: string, headers: Record<string, string>) {
  const key = process.env.GYMTRACK_TRACE_SIGNING_KEY?.trim();
  if (!key || key.length < 32) return;
  const caller = callerForRequest(path, method);
  if (!caller) return;
  const requestId = await webRequestId();
  const traceId = renderTraceId();
  const spanId = randomBytes(8).toString("hex");
  const parent = `00-${traceId}-${spanId}-00`;
  const timestamp = Date.now();
  const signature = createHmac("sha256", key).update(`${timestamp}.${caller}.${parent}`).digest("hex");
  headers["traceparent"] = parent;
  headers["x-gymtrack-caller"] = caller;
  headers["x-gymtrack-trace-signature"] = `${timestamp}.${signature}`;
  const start = performance.now();
  return (phase: "headers" | "body" | "stream", status: number | undefined, outcome: "ok" | "failed" | "cancelled") => {
    if (webSpans.hasSubscribers) {
      webSpans.publish({ requestId, traceId, spanId, caller, timestamp, status, phase, outcome, durationMs: performance.now() - start });
    }
  };
}

export async function timeDashboardRender<T>(render: () => Promise<T>): Promise<T> {
  if (!webSpans.hasSubscribers) return render();
  const timestamp = Date.now();
  const start = performance.now();
  const requestId = webRequestId();
  const traceId = renderTraceId();
  try {
    return await render();
  } finally {
    webSpans.publish({
      phase: "render", requestId: await requestId, traceId, caller: "web.dashboard",
      timestamp, durationMs: performance.now() - start,
    });
  }
}

const DASHBOARD_LOGIN_ENTRY_PATH = "/dashboard-overview?entry=login";

function requiresOrganization(path: string): boolean {
  if (path === DASHBOARD_LOGIN_ENTRY_PATH) return false;
  const pathname = path.split(/[?#]/, 1)[0] ?? path;
  const normalized = pathname.startsWith("/") ? pathname : `/${pathname}`;
  return normalized === "/profile-photos/organization" || ["/announcements", "/dashboard-overview", "/gym-export", "/members", "/member-imports", "/membership-plans", "/memberships", "/membership-deadlines", "/monthly-report", "/notifications", "/payments", "/membership-periods"].some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

/**
 * Keep an upstream application error code only when it is a short, uppercase
 * identifier. Free-form backend `message` text is deliberately discarded: it
 * is not needed for routing and is unbounded provider-controlled content.
 */
export function sanitizeApiErrorCode(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  return SAFE_CODE_PATTERN.test(value) ? value : undefined;
}

function resolveApiUrl(path: string): string | null {
  const base = process.env.GYMTRACK_API_URL?.trim() || process.env.NEXT_PUBLIC_API_URL?.trim();
  if (!base) return null;
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  let end = base.length;
  while (end > 0 && base[end - 1] === "/") end -= 1;
  return `${base.slice(0, end)}${normalizedPath}`;
}

function resolveBypassSecret(): string | undefined {
  return process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
}

/**
 * Loaded lazily so this module stays importable from `node --test` without
 * pulling `next/headers` into the test process. Tests always inject their own
 * `resolveAuth`, so the real request-scoped helper is never reached.
 */
async function defaultResolveAuth(): Promise<GymtrackApiAuth> {
  const { getRequestAuth } = await import("./auth.ts");
  const auth: VerifiedAuth = await getRequestAuth();
  return auth;
}

async function readErrorCode(
  response: Response,
  callerSignal: AbortSignal | undefined,
  composedCallerSignal: AbortSignal | null,
  streaming: boolean,
): Promise<string | undefined> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    if (callerCancelled(streaming, callerSignal, composedCallerSignal)) {
      throwCallerCancelled();
    }
    return undefined;
  }
  if (typeof payload !== "object" || payload === null) return undefined;
  return sanitizeApiErrorCode((payload as Record<string, unknown>).code);
}

function callerCancelled(
  streaming: boolean,
  callerSignal: AbortSignal | undefined,
  composedCallerSignal: AbortSignal | null,
): boolean {
  return (
    !streaming &&
    composedCallerSignal !== null &&
    callerSignal !== undefined &&
    composedCallerSignal.aborted &&
    callerSignal.aborted &&
    Object.is(composedCallerSignal.reason, callerSignal.reason)
  );
}

function signalCancelled(
  callerSignal: AbortSignal | undefined,
  composedSignal: AbortSignal,
): boolean {
  return (
    callerSignal !== undefined &&
    callerSignal.aborted &&
    composedSignal.aborted &&
    Object.is(composedSignal.reason, callerSignal.reason)
  );
}

function throwCallerCancelled(): never {
  throw new GymtrackApiError("unavailable", "Gymtrack API request was cancelled.", {
    status: NO_RESPONSE_STATUS,
    code: REQUEST_CANCELLED_CODE,
  });
}

interface GymtrackApiFetchResult {
  response: Response;
  trace: Awaited<ReturnType<typeof startWebTrace>>;
  callerSignal: AbortSignal | undefined;
  composedSignal: AbortSignal;
}

async function fetchGymtrackApi(
  path: string,
  init: GymtrackApiRequestInit,
  streamSignal?: AbortSignal,
): Promise<GymtrackApiFetchResult> {
  const url = resolveApiUrl(path);
  if (!url) {
    throw new GymtrackApiError(
      "unconfigured",
      "Gymtrack API base URL is not configured.",
      { status: UNCONFIGURED_STATUS, code: API_URL_UNCONFIGURED_CODE },
    );
  }

  const resolveAuth = init.resolveAuth ?? defaultResolveAuth;
  const auth = await resolveAuth();
  if (auth.failure === "unavailable") {
    throw new GymtrackApiError("unavailable", "Gymtrack authentication is unavailable.", {
      status: NO_RESPONSE_STATUS,
      code: NETWORK_FAILURE_CODE,
    });
  }
  if (!auth.user || !auth.accessToken) {
    throw new GymtrackApiError(
      "unauthenticated",
      "No verified Gymtrack session is available for this request.",
      { status: UNAUTHENTICATED_STATUS, code: NO_SESSION_CODE },
    );
  }

  const headers = buildApiHeaders(auth.accessToken, resolveBypassSecret());
  if (init.idempotencyKey !== undefined) {
    if (!/^[A-Za-z0-9._:-]{16,200}$/.test(init.idempotencyKey)) {
      throw new GymtrackApiError("validation", "Invalid request.", { status: 400, code: "INVALID_IDEMPOTENCY_KEY" });
    }
    headers["idempotency-key"] = init.idempotencyKey;
  }
  if (requiresOrganization(path) && init.organizationId === undefined) {
    throw new GymtrackApiError("validation", "Gymtrack organization selection is required.", {
      status: 400,
      code: "ORGANIZATION_SELECTION_REQUIRED",
    });
  }
  if (init.organizationId !== undefined) {
    if (!UUID_PATTERN.test(init.organizationId)) {
      throw new GymtrackApiError("validation", "Gymtrack organization selection is invalid.", {
        status: 400,
        code: "INVALID_ORGANIZATION_ID",
      });
    }
    headers["x-organization-id"] = init.organizationId.toLowerCase();
  }
  if (init.workspaceProjection && (init.method ?? "GET") === "GET") {
    headers[WORKSPACE_PROJECTION_HEADER] = WORKSPACE_PROJECTION_SELECTED;
  }
  const timeoutMs = init.timeoutMs ?? 10_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120_000) {
    throw new GymtrackApiError("validation", "Invalid request timeout.", {
      status: 400,
      code: "VALIDATION_ERROR",
    });
  }
  const callerSignal = init.signal;
  const streaming = Boolean(streamSignal);
  const timeoutSignal = streaming ? null : AbortSignal.timeout(timeoutMs);
  const composedCallerSignal = !streaming && callerSignal && timeoutSignal
    ? AbortSignal.any([callerSignal, timeoutSignal])
    : null;
  if (callerCancelled(streaming, callerSignal, composedCallerSignal)) {
    throwCallerCancelled();
  }
  const upstreamSignal = streamSignal ?? composedCallerSignal ?? timeoutSignal ?? AbortSignal.timeout(timeoutMs);
  const requestInit: RequestInit = {
    method: init.method ?? "GET",
    headers,
    cache: "no-store",
    signal: upstreamSignal,
    ...(streamSignal ? { redirect: "error" } : {}),
  };
  if (init.body !== undefined) {
    headers["content-type"] = "application/json";
    try {
      const body = JSON.stringify(init.body);
      if (body === undefined) throw new Error("Request body is not JSON serializable.");
      requestInit.body = body;
    } catch {
      throw new GymtrackApiError("validation", "Gymtrack request body is invalid.", {
        status: 400,
        code: "REQUEST_SERIALIZATION_FAILED",
      });
    }
  }
  if (init.binaryBody !== undefined) {
    const limit = init.maxBinaryBytes ?? 1_048_576;
    if (init.body !== undefined || !init.binaryContentType || init.binaryBody.byteLength > limit) {
      throw new GymtrackApiError("validation", "Invalid binary request.", { status: 400, code: "VALIDATION_ERROR" });
    }
    headers["content-type"] = init.binaryContentType;
    if (init.importFilename) headers["x-import-filename"] = init.importFilename;
    requestInit.body = new Uint8Array(init.binaryBody);
  }

  if (init.ifNoneMatch !== undefined) headers["if-none-match"] = init.ifNoneMatch;

  const fetcher: GymtrackApiFetcher = init.fetcher ?? fetch;
  const finishTrace = process.env.GYMTRACK_TRACE_SIGNING_KEY
    ? await startWebTrace(path, init.method ?? "GET", headers)
    : undefined;
  let response: Response;
  let status: number | undefined;
  try {
    response = await fetcher(url, requestInit);
    status = response.status;
  } catch {
    // The rejection may embed the request (and therefore the bearer token or
    // the request body). It is discarded rather than re-thrown.
    if (callerCancelled(streaming, callerSignal, composedCallerSignal)) {
      throwCallerCancelled();
    }
    throw new GymtrackApiError("unavailable", "Gymtrack API request failed.", {
      status: NO_RESPONSE_STATUS,
      code: NETWORK_FAILURE_CODE,
    });
  } finally {
    finishTrace?.("headers", status, status === undefined ? "failed" : "ok");
  }

  const notModified = response.status === 304 && init.ifNoneMatch !== undefined;
  if (!response.ok && !notModified) {
    const code = await readErrorCode(response, callerSignal, composedCallerSignal, streaming)
      .finally(() => finishTrace?.("body", response.status, "failed"));
    throw new GymtrackApiError(
      response.status === UNAUTHENTICATED_STATUS ? "unauthenticated" : "unavailable",
      "Gymtrack API request was rejected.",
      { status: response.status, code },
    );
  }

  return { response, callerSignal, composedSignal: upstreamSignal, trace: finishTrace };
}

async function performGymtrackApiRequest<T>(
  path: string,
  init: GymtrackApiRequestInit,
): Promise<{ status: number; data: T; workspaceProjection: boolean }> {
  const { response, callerSignal, composedSignal, trace } = await fetchGymtrackApi(path, init);
  const workspaceProjection = init.workspaceProjection === true &&
    response.headers.get(WORKSPACE_PROJECTION_HEADER) === WORKSPACE_PROJECTION_SELECTED;
  let data: unknown;
  try {
    data = (init.method === "DELETE" || init.method === "PUT") && response.status === 204 ? null : await response.json();
  } catch {
    trace?.("body", response.status, callerSignal?.aborted ? "cancelled" : "failed");
    if (signalCancelled(callerSignal, composedSignal)) {
      throwCallerCancelled();
    }
    throw new GymtrackApiError(
      "unavailable",
      "Gymtrack API returned an unreadable response.",
      { status: MALFORMED_RESPONSE_STATUS, code: MALFORMED_RESPONSE_CODE },
    );
  }
  trace?.("body", response.status, "ok");
  return { status: response.status, data: data as T, workspaceProjection };
}

/**
 * Perform an authenticated API request. Throws `GymtrackApiError` for every
 * failure, so callers must handle unauthenticated / unconfigured / unavailable
 * as distinct typed outcomes.
 */
export async function requestGymtrackApi<T = unknown>(
  path: string,
  init: GymtrackApiRequestInit = {},
): Promise<T> {
  const { data } = await performGymtrackApiRequest<T>(path, init);
  return data;
}

export interface PublicGymtrackApiRequestInit {
  /** Allowlisted anonymous operation body. */
  body: unknown;
  /** Client-generated technical retry key. */
  idempotencyKey?: string;
  /** Visitor address relayed by the Route Handler, only with `relaySecret`. */
  clientAddress?: string;
  /** Server-only shared secret proving the relay hop. */
  relaySecret?: string;
  /** Defaults to the global `fetch`. Tests inject a stub. */
  fetcher?: GymtrackApiFetcher;
}

export interface PublicGymtrackApiResult {
  status: number;
  data: unknown;
}

/**
 * The anonymous transport for Book a Demo and invitation account eligibility.
 *
 * This is deliberately separate from `performGymtrackApiRequest`: it resolves
 * no session, never fabricates an identity and never sends `Authorization`.
 * It only calls the explicitly allowlisted unversioned paths, never a
 * general way around the authenticated transport. Failure objects keep only a
 * status and sanitized body for the caller to whitelist; provider/driver text
 * is not returned.
 */
export async function requestGymtrackPublicApi(
  path: string,
  init: PublicGymtrackApiRequestInit,
): Promise<PublicGymtrackApiResult> {
  if (!PUBLIC_PATHS.has(path)) {
    throw new GymtrackApiError("validation", "Unsupported public API path.", {
      status: 400,
      code: "UNSUPPORTED_PUBLIC_PATH",
    });
  }
  const url = resolveApiUrl(path);
  if (!url) {
    throw new GymtrackApiError(
      "unconfigured",
      "Gymtrack API base URL is not configured.",
      { status: UNCONFIGURED_STATUS, code: API_URL_UNCONFIGURED_CODE },
    );
  }

  const headers: Record<string, string> = {
    "content-type": "application/json",
  };
  if (init.idempotencyKey) headers["Idempotency-Key"] = init.idempotencyKey;
  const address = init.clientAddress?.trim();
  if (address) headers["x-gymtrack-demo-client-address"] = address;
  const relaySecret = init.relaySecret?.trim();
  if (relaySecret) headers["x-gymtrack-demo-relay-secret"] = relaySecret;
  const bypassSecret = resolveBypassSecret();
  if (bypassSecret?.trim()) {
    headers[VERCEL_PROTECTION_BYPASS_HEADER] = bypassSecret;
  }

  let body: string;
  try {
    const serialized = JSON.stringify(init.body);
    if (serialized === undefined) throw new Error("not serializable");
    body = serialized;
  } catch {
    throw new GymtrackApiError("validation", "Gymtrack request body is invalid.", {
      status: 400,
      code: "REQUEST_SERIALIZATION_FAILED",
    });
  }

  const fetcher: GymtrackApiFetcher = init.fetcher ?? fetch;
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers,
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
  } catch {
    throw new GymtrackApiError("unavailable", "Gymtrack API request failed.", {
      status: NO_RESPONSE_STATUS,
      code: NETWORK_FAILURE_CODE,
    });
  }

  let data: unknown;
  try {
    data = await response.json();
  } catch {
    throw new GymtrackApiError(
      "unavailable",
      "Gymtrack API returned an unreadable response.",
      { status: MALFORMED_RESPONSE_STATUS, code: MALFORMED_RESPONSE_CODE },
    );
  }
  return { status: response.status, data };
}


/**
 * Result-returning wrapper. "Unauthenticated" and "configuration missing" stay
 * distinguishable from a generic transport failure instead of collapsing into
 * one opaque error.
 */
export async function tryRequestGymtrackApi<T = unknown>(
  path: string,
  init: GymtrackApiRequestInit = {},
): Promise<GymtrackApiResult<T>> {
  try {
    const { status, data, workspaceProjection } = await performGymtrackApiRequest<T>(path, init);
    return workspaceProjection ? { ok: true, status, data, workspaceProjection } : { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}


function timedStream({ response, trace }: GymtrackApiFetchResult) {
  if (!trace || !response.body) return response.body;
  const reader = response.body.getReader();
  let settled = false;
  const finish = (outcome: "ok" | "failed" | "cancelled") => {
    if (settled) return;
    settled = true;
    trace("stream", response.status, outcome);
  };
  return new ReadableStream<Uint8Array<ArrayBuffer>>({
    async pull(controller) {
      try {
        const part = await reader.read();
        if (settled) return;
        if (part.done) {
          controller.close();
          finish("ok");
        } else controller.enqueue(part.value);
      } catch (error) {
        finish("failed");
        throw error;
      }
    },
    cancel(reason) {
      finish("cancelled");
      return reader.cancel(reason);
    },
  }, { highWaterMark: 0 });
}

export async function tryRequestGymtrackImportTemplate(
  format: "xlsx" | "csv",
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<Response>> {
  try {
    const { response } = await fetchGymtrackApi(`/member-imports/template?format=${format}`, {
      ...init,
      method: "GET",
    });
    return { ok: true, status: response.status, data: response };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportInspect<T = unknown>(
  siteId: string,
  sheet: string | undefined,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "binaryBody" | "importFilename" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    if (!UUID_PATTERN.test(siteId)) {
      throw new GymtrackApiError("validation", "Invalid site.", { status: 400, code: "VALIDATION_ERROR" });
    }
    const query = new URLSearchParams({ siteId: siteId.toLowerCase() });
    if (sheet) query.set("sheet", sheet);
    const { status, data } = await performGymtrackApiRequest<T>(`/member-imports/inspect?${query}`, {
      ...init,
      method: "POST",
      binaryContentType: "application/octet-stream",
      maxBinaryBytes: 5_242_880,
    });
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

const IMPORT_DRAFT_DRAFT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IMPORT_DRAFT_MAPPING_FIELDS = new Set([
  "fullName", "firstName", "lastName", "phone", "email", "planName", "endDate",
]);

function requireImportDraftId(draftId: string): string {
  if (!IMPORT_DRAFT_DRAFT_ID.test(draftId)) {
    throw new GymtrackApiError("validation", "Invalid import draft.", { status: 400, code: "VALIDATION_ERROR" });
  }
  return draftId.toLowerCase();
}

function importDraftPageQuery(page: number | undefined, pageSize: number | undefined): string {
  const query = new URLSearchParams();
  if (page !== undefined) {
    if (!Number.isInteger(page) || page < 1) throw new GymtrackApiError("validation", "Invalid page.", { status: 400, code: "VALIDATION_ERROR" });
    query.set("page", String(page));
  }
  if (pageSize !== undefined) {
    if (!Number.isInteger(pageSize) || pageSize < 1) throw new GymtrackApiError("validation", "Invalid page size.", { status: 400, code: "VALIDATION_ERROR" });
    query.set("pageSize", String(pageSize));
  }
  return query.toString();
}

export async function tryRequestGymtrackImportCreateDraft<T = unknown>(
  siteId: string,
  sheet: string | undefined,
  mapping: ReadonlyArray<string | null> | undefined,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "binaryBody" | "importFilename" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    if (!UUID_PATTERN.test(siteId)) {
      throw new GymtrackApiError("validation", "Invalid site.", { status: 400, code: "VALIDATION_ERROR" });
    }
    const query = new URLSearchParams({ siteId: siteId.toLowerCase() });
    if (sheet) {
      if (sheet.length > 120) throw new GymtrackApiError("validation", "Invalid sheet.", { status: 400, code: "VALIDATION_ERROR" });
      query.set("sheet", sheet);
    }
    if (mapping !== undefined) {
      if (mapping.length > 50 || !mapping.every((entry) => entry === null || (typeof entry === "string" && IMPORT_DRAFT_MAPPING_FIELDS.has(entry)))) {
        throw new GymtrackApiError("validation", "Invalid mapping.", { status: 400, code: "VALIDATION_ERROR" });
      }
      query.set("mapping", JSON.stringify(mapping));
    }
    const { status, data } = await performGymtrackApiRequest<T>(`/member-imports/drafts?${query}`, {
      ...init,
      method: "POST",
      binaryContentType: "application/octet-stream",
      maxBinaryBytes: 5_242_880,
    });
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackPreparedImport<T = unknown>(
  organizationId: string,
  siteId: string,
  action: "check" | "send",
  init: Pick<GymtrackApiRequestInit, "binaryBody" | "importFilename" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  if (!UUID_PATTERN.test(organizationId) || !UUID_PATTERN.test(siteId)) {
    return { ok: false, error: new GymtrackApiError("validation", "Invalid gym or site.", { status: 400, code: "VALIDATION_ERROR" }) };
  }
  return tryRequestGymtrackApi<T>(
    `/v1/admin/organizations/${organizationId}/member-imports${action === "check" ? "/check" : ""}?siteId=${siteId}`,
    { ...init, method: "POST", binaryContentType: "application/octet-stream", maxBinaryBytes: 5_242_880 },
  );
}

export async function tryRequestGymtrackImportDrafts<T = unknown>(
  organizationId: string,
  page: number | undefined,
  pageSize: number | undefined,
  init: Pick<GymtrackApiRequestInit, "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const query = importDraftPageQuery(page, pageSize);
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts${query ? `?${query}` : ""}`,
      { ...init, method: "GET", organizationId },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportDraft<T = unknown>(
  draftId: string,
  filters: { status?: string; page?: number; pageSize?: number },
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    const query = new URLSearchParams(importDraftPageQuery(filters.page, filters.pageSize));
    if (filters.status !== undefined) {
      if (!["ready", "duplicate", "error", "skipped"].includes(filters.status)) {
        throw new GymtrackApiError("validation", "Invalid status.", { status: 400, code: "VALIDATION_ERROR" });
      }
      query.set("status", filters.status);
    }
    const suffix = query.size > 0 ? `?${query}` : "";
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}${suffix}`,
      { ...init, method: "GET" },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportPatchRow<T = unknown>(
  draftId: string,
  rowNumber: number,
  patch: object,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    if (!Number.isInteger(rowNumber) || rowNumber < 2 || rowNumber > 100000) {
      throw new GymtrackApiError("validation", "Invalid row.", { status: 400, code: "VALIDATION_ERROR" });
    }
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}/rows/${rowNumber}`,
      { ...init, method: "PATCH", body: patch },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportSelection<T = unknown>(
  draftId: string,
  selection: { selectedRowNumbers: readonly number[] } | { action: "selectFirstReady" },
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    let body: { selectedRowNumbers: readonly number[] } | { action: "selectFirstReady" };
    if ("action" in selection) {
      if (selection.action !== "selectFirstReady") {
        throw new GymtrackApiError("validation", "Invalid selection.", { status: 400, code: "VALIDATION_ERROR" });
      }
      body = { action: "selectFirstReady" };
    } else {
      if (selection.selectedRowNumbers.length > 2000
        || !selection.selectedRowNumbers.every((value) => Number.isInteger(value) && value >= 2)) {
        throw new GymtrackApiError("validation", "Invalid selection.", { status: 400, code: "VALIDATION_ERROR" });
      }
      body = { selectedRowNumbers: selection.selectedRowNumbers };
    }
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}/selection`,
      { ...init, method: "PATCH", body },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportSaveDraft<T = unknown>(
  draftId: string,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}/save`,
      { ...init, method: "POST" },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportCancelDraft<T = unknown>(
  draftId: string,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}/cancel`,
      { ...init, method: "POST" },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportConfirmDraft<T = unknown>(
  draftId: string,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}/import`,
      { ...init, method: "POST", timeoutMs: 120_000 },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportContinueDraft<T = unknown>(
  draftId: string,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}/continue`,
      { ...init, method: "POST", timeoutMs: 120_000 },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportResult<T = unknown>(
  draftId: string,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}/result`,
      { ...init, method: "GET" },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportUndoPreview<T = unknown>(
  draftId: string,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
  group?: "kept" | "removable",
  after?: number,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    const query = new URLSearchParams();
    if (group !== undefined) query.set("group", group);
    if (after !== undefined) query.set("after", String(after));
    const params = query.toString();
    const suffix = params ? `?${params}` : "";
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}/undo-preview${suffix}`,
      { ...init, method: "GET" },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export async function tryRequestGymtrackImportUndoDraft<T = unknown>(
  draftId: string,
  init: Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<T>> {
  try {
    const id = requireImportDraftId(draftId);
    const { status, data } = await performGymtrackApiRequest<T>(
      `/member-imports/drafts/${id}/undo`,
      { ...init, method: "POST", timeoutMs: 120_000 },
    );
    return { ok: true, status, data };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

async function requestGymtrackDownload(
  path: string,
  init: GymtrackApiRequestInit,
  expectedType: "text/csv" | "application/zip" | "application/pdf",
  clientSignal: AbortSignal,
): Promise<GymtrackApiResult<ReadableStream<Uint8Array>>> {
  try {
    const signal = AbortSignal.any([clientSignal, AbortSignal.timeout(120_000)]);
    const { response } = await fetchGymtrackApi(path, init, signal);
    const mediaType = response.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (response.status !== 200 || mediaType !== expectedType || !response.body) {
      await response.body?.cancel();
      throw new GymtrackApiError("unavailable", "Gymtrack API returned an invalid download response.", {
        status: MALFORMED_RESPONSE_STATUS, code: MALFORMED_RESPONSE_CODE,
      });
    }
    return { ok: true, status: response.status, data: response.body };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

type GymtrackDownloadInit = Pick<GymtrackApiRequestInit, "organizationId" | "resolveAuth" | "fetcher">;

export async function tryRequestGymtrackImportRefusedCsv(
  draftId: string,
  init: GymtrackDownloadInit,
  clientSignal: AbortSignal,
): Promise<GymtrackApiResult<ReadableStream<Uint8Array>>> {
  try {
    const id = requireImportDraftId(draftId);
    return await requestGymtrackDownload(`/member-imports/drafts/${id}/refused.csv`, { ...init, method: "GET" }, "text/csv", clientSignal);
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export function tryRequestGymtrackGymExport(
  password: string,
  init: GymtrackDownloadInit,
  clientSignal: AbortSignal,
): Promise<GymtrackApiResult<ReadableStream<Uint8Array>>> {
  return requestGymtrackDownload("/gym-export", { ...init, method: "POST", body: { password } }, "application/zip", clientSignal);
}

export function tryRequestGymtrackReportFile(
  body: { month: string; siteId: string | null; format: "pdf" | "csv" },
  init: GymtrackDownloadInit,
  clientSignal: AbortSignal,
): Promise<GymtrackApiResult<ReadableStream<Uint8Array>>> {
  return requestGymtrackDownload("/monthly-report/file", { ...init, method: "POST", body },
    body.format === "pdf" ? "application/pdf" : "text/csv", clientSignal);
}

export async function tryRequestGymtrackPhoto(
  path: string,
  init: Pick<GymtrackApiRequestInit, "method" | "organizationId" | "binaryBody" | "binaryContentType" | "ifNoneMatch" | "resolveAuth" | "fetcher" | "signal">,
): Promise<GymtrackApiResult<Response>> {
  try {
    if (!/^\/profile-photos\/(?:members\/[0-9a-f-]{36}|staff\/[0-9a-f-]{36}|me|organization)$/.test(path)) {
      throw new GymtrackApiError("validation", "Invalid photo path.", { status: 400, code: "INVALID_PHOTO" });
    }
    const { response } = await fetchGymtrackApi(path, init);
    return { ok: true, status: response.status, data: response };
  } catch (error) {
    return { ok: false, error: toGymtrackApiError(error) };
  }
}

export function tryRequestGymtrackDeadlineCsv(
  path: string,
  init: GymtrackDownloadInit,
  clientSignal: AbortSignal,
): Promise<GymtrackApiResult<ReadableStream<Uint8Array>>> {
  return requestGymtrackDownload(path, init, "text/csv", clientSignal);
}

export type DashboardOverviewOpening =
  | {
    readonly outcome: "stream";
    readonly user: NonNullable<GymtrackApiAuth["user"]>;
    readonly body: ReadableStream<Uint8Array<ArrayBuffer>>;
  }
  | { readonly outcome: "refused"; readonly reason?: "unauthenticated" | "forbidden" }
  | { readonly outcome: "failed" };

const OVERVIEW_REFUSED: DashboardOverviewOpening = { outcome: "refused" };
const OVERVIEW_FAILED: DashboardOverviewOpening = { outcome: "failed" };

export async function requestGymtrackDashboardOverview(
  organizationId: string | null,
  identity: string | Promise<string | null> | null,
  signal?: AbortSignal,
): Promise<DashboardOverviewOpening> {
  const auth = await defaultResolveAuth();
  if (auth.failure === "unavailable") return OVERVIEW_FAILED;
  const user = auth.user;
  const userId = user?.id;
  if (!user || !userId || !auth.accessToken) return { outcome: "refused", reason: "unauthenticated" };
  if (typeof identity === "string" && userId !== identity) return OVERVIEW_REFUSED;

  const timeout = AbortSignal.timeout(10_000);
  let result: GymtrackApiFetchResult;
  try {
    result = await fetchGymtrackApi(organizationId === null ? DASHBOARD_LOGIN_ENTRY_PATH : "/dashboard-overview", {
      ...(organizationId === null ? {} : { organizationId }),
      resolveAuth: async () => auth,
    }, signal ? AbortSignal.any([signal, timeout]) : timeout);
  } catch (error) {
    if (identity !== null && typeof identity !== "string" && await identity !== userId) return OVERVIEW_REFUSED;
    if (error instanceof GymtrackApiError && error.status === UNAUTHENTICATED_STATUS) {
      return { outcome: "refused", reason: "unauthenticated" };
    }
    if (error instanceof GymtrackApiError && error.status === 403) return { outcome: "refused", reason: "forbidden" };
    throw error;
  }
  const { response } = result;
  if (identity !== null && typeof identity !== "string" && await identity !== userId) {
    result.trace?.("stream", response.status, "cancelled");
    await response.body?.cancel().catch(() => undefined);
    return OVERVIEW_REFUSED;
  }
  if (!response.body || response.headers.get("content-type")?.split(";", 1)[0] !== "application/x-ndjson") {
    result.trace?.("stream", response.status, "failed");
    await response.body?.cancel();
    return OVERVIEW_FAILED;
  }
  const body = timedStream(result);
  return body ? { outcome: "stream", user, body } : OVERVIEW_FAILED;
}

export type PaymentLedgerOpening =
  | { outcome: "stream"; user: NonNullable<GymtrackApiAuth["user"]>; body: ReadableStream<Uint8Array<ArrayBuffer>> }
  | { outcome: "unauthenticated" | "forbidden" | "validation" | "unavailable" };

export async function requestGymtrackPaymentLedger(
  organizationId: string,
  query: URLSearchParams,
): Promise<PaymentLedgerOpening> {
  if (!UUID_PATTERN.test(organizationId)) return { outcome: "forbidden" };
  try {
    const auth = await defaultResolveAuth();
    if (auth.failure === "unavailable") return { outcome: "unavailable" };
    if (!auth.user?.id || !auth.accessToken) return { outcome: "unauthenticated" };
    const result = await fetchGymtrackApi(`/payments/ledger-stream?${query.toString()}`, {
      organizationId,
      resolveAuth: async () => auth,
    }, AbortSignal.timeout(10_000));
    const { response } = result;
    if (!response.body || response.headers.get("content-type")?.split(";", 1)[0] !== "application/x-ndjson") {
      result.trace?.("stream", response.status, "failed");
      await response.body?.cancel().catch(() => undefined);
      return { outcome: "unavailable" };
    }
    const body = timedStream(result);
    return body ? { outcome: "stream", user: auth.user, body } : { outcome: "unavailable" };
  } catch (error) {
    if (error instanceof GymtrackApiError) {
      if (error.status === 401) return { outcome: "unauthenticated" };
      if (error.status === 403) return { outcome: "forbidden" };
      if (error.status === 400) return { outcome: "validation" };
    }
    return { outcome: "unavailable" };
  }
}
