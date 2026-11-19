/**
 * Admin Lite (GYM-32) — the one module that talks to `/v1/admin/**`.
 *
 * ---------------------------------------------------------------------------
 * TRANSPORT OWNERSHIP
 * ---------------------------------------------------------------------------
 * Every authenticated call goes through `requestGymtrackApi` in
 * `apps/web/src/lib/api/server-api.ts`, the app's single server transport. This
 * module owns **no** transport concerns: it never resolves verified auth, never
 * builds an `Authorization` header, never reads `NEXT_PUBLIC_API_URL`, never
 * reads the Vercel protection-bypass secret, and never performs a raw `fetch`
 * or normalizes a network failure. Those live in exactly one place so they can
 * be audited once.
 *
 * What this module does own, and what is unit-tested from `admin.test.mjs`:
 * the Admin endpoint paths, request-body builders, response normalizers,
 * lifecycle/readiness presentation, safe Admin error classification, and the
 * server-side overview composition.
 *
 * A malformed API body throws `AdminContractError` rather than being silently
 * dropped, so an API regression can never render as an empty Admin list.
 *
 * Platform Admin authorization is not here either: it reads the canonical
 * `getMeContext()` through `admin-access.ts`.
 */

import {
  tryRequestGymtrackApi,
  type GymtrackApiAuth,
  type GymtrackApiError,
  type GymtrackApiFetcher,
} from "./server-api.ts";

export type OrganizationStatus = "provisioning" | "active" | "suspended";

export type ReadinessRequirement = "site_required" | "active_owner_required";

export interface AdminOrganization {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly phone: string | null;
  readonly email: string | null;
  readonly currency: string;
  readonly timezone: string;
  readonly status: OrganizationStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AdminSite {
  readonly id: string;
  readonly organizationId: string;
  readonly name: string;
  readonly timezone: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type DemoApplicationStatus = "pending" | "rejected" | "approved";

export interface AdminApplication {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phone: string;
  readonly gymName: string;
  readonly status: DemoApplicationStatus;
  readonly decisionVersion: number;
  readonly submittedAt: string;
  readonly updatedAt: string;
  readonly decidedAt: string | null;
  readonly decidedByAuthUserId: string | null;
}

/** The persisted states of one provisioning operation. */
export const ADMIN_PROVISIONING_STATUSES = [
  "claimed",
  "auth_pending",
  "finalized",
  "failed",
  "reconciliation_required",
  "held",
] as const;
export type AdminProvisioningStatus = (typeof ADMIN_PROVISIONING_STATUSES)[number];

/**
 * The persisted stages of one provisioning operation.
 *
 * `organization_created` and `owner_created` are recovery-only stages: the
 * finalize writes the organization and the Owner in one transaction, so the
 * normal flow never persists them. The vocabulary still accepts them, because
 * a reconciler-visible state must never be turned into a contract failure.
 */
export const ADMIN_PROVISIONING_STAGES = [
  "claimed",
  "principal_created",
  "finalized",
  "organization_created",
  "owner_created",
] as const;
export type AdminProvisioningStage = (typeof ADMIN_PROVISIONING_STAGES)[number];

export interface AdminProvisioningState {
  readonly operationId: string;
  readonly status: AdminProvisioningStatus;
  readonly stage: AdminProvisioningStage;
  readonly attempt: number;
  readonly fence: number;
  readonly leaseExpiresAt: string | null;
  readonly organizationId: string;
  readonly ownerCreated: boolean;
  readonly siteCount: number;
  readonly failureCode: string | null;
  /**
   * Whether an explicit Admin retry would do anything. The server owns the
   * lease, attempt and fence rules; the browser only reads the answer.
   */
  readonly retryable: boolean;
  readonly onboardingDelivery: AdminCredentialDeliveryState | null;
  readonly updatedAt: string;
}

export interface AdminCredentialDeliveryState {
  readonly status: "not_started" | "pending" | "sent" | "failed" | "unknown" | "superseded";
  readonly generation: number;
  readonly failureCode: string | null;
  readonly expiresAt: string;
  readonly canReissue: boolean;
}

export interface AdminApprovalView {
  readonly application: AdminApplication;
  readonly provisioning: AdminProvisioningState | null;
}

export interface OrganizationReadiness {
  readonly siteCount: number;
  readonly activeOwnerCount: number;
  readonly ready: boolean;
  readonly missing: readonly ReadinessRequirement[];
}

export interface OwnerInvitation {
  readonly id: string;
  readonly targetEmail: string;
  readonly targetRole: string;
  readonly expiresAt: string;
  readonly createdAt: string;
}

export interface CreatedOwnerInvitation extends OwnerInvitation {
  readonly token: string;
}

/**
 * Sentinel used by the tests to observe whether the server-only bypass was
 * attached to an outbound request. Never sent, never rendered.
 */
export const ADMIN_BYPASS_SENTINEL = "__gymtrack_admin_bypass_attached__";

/** An API or authorization failure that is safe to surface as a message. */
export class AdminApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "AdminApiError";
    this.status = status;
    this.code = code;
  }
}

/**
 * The API answered, but not with the documented shape. Modelled as a 502 so
 * callers keep one `instanceof AdminApiError` branch; it can never be
 * mistaken for "no organizations" or "no access".
 */
export class AdminContractError extends AdminApiError {
  constructor(message: string) {
    super(message, 502, "ADMIN_CONTRACT_MISMATCH");
    this.name = "AdminContractError";
  }
}

/**
 * The sanitized reasons an approval command can conflict with.
 *
 * The set is closed: the browser classifies on the code, never on prose, and
 * an unknown code falls back to the generic conflict handling.
 */
export const ADMIN_APPROVAL_CONFLICT_CODES = [
  "APPLICATION_DECISION_STALE",
  "APPLICATION_ALREADY_DECIDED",
  "APPROVAL_IN_PROGRESS",
  "APPROVAL_RECONCILIATION_REQUIRED",
  "APPROVAL_HELD",
] as const;
export type AdminApprovalConflictCode = (typeof ADMIN_APPROVAL_CONFLICT_CODES)[number];

/**
 * The fixed sentence of every approval conflict.
 *
 * The lifecycle conflict sentence is not reused here: for an approval the
 * readiness requirement is ZERO sites, so telling the Admin to satisfy the
 * readiness requirements would be a false instruction.
 */
const APPROVAL_CONFLICT_MESSAGES: Record<AdminApprovalConflictCode, string> = {
  APPLICATION_DECISION_STALE:
    "The stored decision moved on. The application was reloaded; confirm again to approve with the current version.",
  APPLICATION_ALREADY_DECIDED:
    "This application was already decided. The stored decision was reloaded.",
  APPROVAL_IN_PROGRESS: "Approval is already in progress for this application.",
  APPROVAL_RECONCILIATION_REQUIRED:
    "This application needs reconciliation. Gymtrack did not confirm the outcome, so no automatic retry is sent and none can be started until the outcome is reconciled.",
  APPROVAL_HELD: "Provisioning is on hold. An Admin must resume it.",
};

function isAdminApprovalConflictCode(value: string | undefined): value is AdminApprovalConflictCode {
  return (
    typeof value === "string" &&
    (ADMIN_APPROVAL_CONFLICT_CODES as readonly string[]).includes(value)
  );
}

/**
 * An approval conflict with a typed reason.
 *
 * It is a subclass of `AdminApiError`, so the existing status-based branches
 * keep working, and it carries the reason the Admin has to act on.
 */
export class AdminApprovalConflictError extends AdminApiError {
  readonly reason: AdminApprovalConflictCode;

  constructor(reason: AdminApprovalConflictCode) {
    super(APPROVAL_CONFLICT_MESSAGES[reason], 409, reason);
    this.name = "AdminApprovalConflictError";
    this.reason = reason;
  }
}

const UNAVAILABLE_MESSAGE =
  "Gymtrack is temporarily unavailable. Try again shortly.";
const GENERIC_REQUEST_MESSAGE = "The request could not be completed. Try again.";

/**
 * A 409 from the Admin API is always a lifecycle or readiness precondition:
 * "requires at least one site", "requires exactly one active Owner", "only
 * provisioning or suspended organizations can be activated". The specific
 * reason is a server string and is not echoed back; the Admin is told what to
 * do instead.
 */
const LIFECYCLE_CONFLICT_MESSAGE =
  "That change conflicts with the organization's current setup. Review the readiness requirements and try again.";

// ---------------------------------------------------------------------------
// Transport adapter
//
// All auth, base-URL, bearer, bypass-secret, networking and JSON concerns are
// owned by `server-api.ts`. This adapter only shapes the Admin call and
// reclassifies the transport's typed failure into the Admin error vocabulary.
// ---------------------------------------------------------------------------

/** Test seam: the canonical transport's fetcher. */
export type AdminFetch = GymtrackApiFetcher;

/** Test seam: the canonical transport's auth resolver. */
export type AdminAuthSnapshot = GymtrackApiAuth;

export interface AdminRequestDependencies {
  /** Injected by tests. Defaults to the global `fetch`. */
  readonly fetcher?: AdminFetch;
  /** Injected by tests. Defaults to `getRequestAuth()`. */
  readonly resolveAuth?: () => Promise<AdminAuthSnapshot>;
}

export interface AdminCallOptions extends AdminRequestDependencies {
  readonly method?: string;
  readonly body?: unknown;
}

/**
 * How many organizations the Admin overview may hydrate at once.
 *
 * The DEV database sits behind the Supabase session-mode pooler with a project
 * pool of 15 sessions, and the API process now holds at most one session per
 * instance. The previous value of 5, combined with a three-way `Promise.all`
 * inside each worker, let one page load emit up to 15 simultaneous API requests.
 * That was enough on its own to consume the whole pool and return HTTP 500
 * (`EMAXCONNSESSION`) to `/v1/me/context` and the Admin routes alike.
 *
 * Bounding this to 2 keeps one Admin overview render from being able to starve
 * unrelated traffic. This is a capacity guard, not a correctness change: a real
 * database outage still surfaces as a real failure and is never swallowed.
 */
const ADMIN_OVERVIEW_CONCURRENCY = 2;

/**
 * Upper bound on Admin *detail* requests in flight from a single overview load.
 *
 * Each worker loads sites, readiness and invitations strictly one after another,
 * so the worker count is also the number of detail requests in flight. Asserted by
 * `loadAdminOrganizationOverviews issues at most this many concurrent detail
 * requests` in `admin.test.mjs`.
 */
export const ADMIN_OVERVIEW_MAX_INFLIGHT_REQUESTS = ADMIN_OVERVIEW_CONCURRENCY;

/**
 * Translate a transport failure into the Admin error vocabulary.
 *
 * Classification uses only the preserved HTTP status and sanitized application
 * code. The transport deliberately discards arbitrary backend message text, so
 * nothing here parses prose — an outage, a contract mismatch and an access
 * denial stay distinguishable without trusting a server string.
 */
function adminErrorFromTransport(error: GymtrackApiError): AdminApiError {
  const status = error.status;
  if (error.kind === "unauthenticated" || status === 401) {
    return new AdminApiError("Sign in to continue.", 401, error.code ?? "UNAUTHENTICATED");
  }
  if (status === 403) {
    return new AdminApiError("Your Platform Admin access is no longer active.", 403, error.code);
  }
  if (status === 409 && isAdminApprovalConflictCode(error.code)) {
    // The approval conflicts are classified by their sanitized code, before
    // the generic conflict branch, so an approval never renders the
    // organization lifecycle sentence.
    return new AdminApprovalConflictError(error.code);
  }
  if (status === 502) {
    return new AdminContractError("Gymtrack returned an unreadable Admin response.");
  }
  if (status >= 500 || status === 0) {
    return new AdminApiError(UNAVAILABLE_MESSAGE, status >= 500 ? status : 503, error.code);
  }
  return new AdminApiError(GENERIC_REQUEST_MESSAGE, status, error.code);
}

/**
 * Single authenticated server-side call to the Gymtrack API, delegated to the
 * app's one canonical transport.
 *
 * Order of checks is inherited from `server-api.ts` and is asserted by tests:
 *   1. missing `NEXT_PUBLIC_API_URL` -> unavailable (never "no access")
 *   2. missing verified access token  -> unauthenticated
 *   3. transport failure / non-JSON   -> unavailable
 *   4. non-2xx                        -> the API's own status and safe code
 */
export async function requestAdminApi<T>(
  path: string,
  options: AdminCallOptions = {},
): Promise<T> {
  const { fetcher, resolveAuth, method, body } = options;
  const result = await tryRequestGymtrackApi<unknown>(path, {
    ...(method !== undefined ? { method } : {}),
    ...(body !== undefined ? { body } : {}),
    ...(fetcher ? { fetcher } : {}),
    ...(resolveAuth ? { resolveAuth } : {}),
  });
  if (result.ok) return result.data as T;
  throw adminErrorFromTransport(result.error);
}

// ---------------------------------------------------------------------------
// Response normalizers — strict on purpose.
//
// A malformed body throws `AdminContractError` instead of being silently
// dropped, so an API regression can never render as an empty Admin list.
// ---------------------------------------------------------------------------

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function contractFail(message: string): never {
  throw new AdminContractError(`Unexpected Gymtrack Admin data: ${message}`);
}

function contractObject(value: unknown, context: string): Record<string, unknown> {
  const record = asRecord(value);
  if (record === null) contractFail(`${context} must be an object.`);
  return record;
}

function contractArray(value: unknown, context: string): unknown[] {
  if (!Array.isArray(value)) contractFail(`${context} must be an array.`);
  return value;
}

function contractText(
  record: Record<string, unknown>,
  key: string,
  context: string,
): string {
  const value = record[key];
  if (typeof value !== "string" || value.length === 0) {
    contractFail(`${context} is missing a non-empty "${key}".`);
  }
  return value;
}

function contractTimestamp(
  record: Record<string, unknown>,
  key: string,
  context: string,
): string {
  const value = contractText(record, key, context);
  if (Number.isNaN(Date.parse(value))) {
    contractFail(`${context} has an unreadable "${key}".`);
  }
  return value;
}

function contractNullableText(
  record: Record<string, unknown>,
  key: string,
  context: string,
): string | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") contractFail(`${context} has a non-string "${key}".`);
  return value;
}

function contractStatus(
  value: unknown,
  context: string,
): OrganizationStatus {
  if (
    value === "provisioning" ||
    value === "active" ||
    value === "suspended"
  ) {
    return value;
  }
  return contractFail(`${context} has an unknown lifecycle status.`);
}

function contractCount(
  value: unknown,
  key: string,
  context: string,
): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    contractFail(`${context} has a non-integer "${key}".`);
  }
  return value;
}

function normalizeStatusRecord(
  value: unknown,
  context: string,
): Record<string, unknown> {
  return contractObject(value, context);
}

export function normalizeAdminOrganization(value: unknown): AdminOrganization {
  const context = "organization";
  const record = normalizeStatusRecord(value, context);
  return {
    id: contractText(record, "id", context),
    name: contractText(record, "name", context),
    slug: contractText(record, "slug", context),
    phone: contractNullableText(record, "phone", context),
    email: contractNullableText(record, "email", context),
    currency: contractText(record, "currency", context),
    timezone: contractText(record, "timezone", context),
    status: contractStatus(record["status"], context),
    createdAt: contractTimestamp(record, "createdAt", context),
    updatedAt: contractTimestamp(record, "updatedAt", context),
  };
}

export function normalizeAdminOrganizations(value: unknown): AdminOrganization[] {
  return contractArray(value, "organizations").map((item) =>
    normalizeAdminOrganization(item),
  );
}

export function normalizeAdminSite(value: unknown): AdminSite {
  const context = "site";
  const record = contractObject(value, context);
  return {
    id: contractText(record, "id", context),
    organizationId: contractText(record, "organizationId", context),
    name: contractText(record, "name", context),
    timezone: contractText(record, "timezone", context),
    createdAt: contractTimestamp(record, "createdAt", context),
    updatedAt: contractTimestamp(record, "updatedAt", context),
  };
}

export function normalizeAdminSites(value: unknown): AdminSite[] {
  return contractArray(value, "sites").map((item) => normalizeAdminSite(item));
}

export function normalizeOrganizationReadiness(
  value: unknown,
): OrganizationReadiness {
  const context = "readiness";
  const record = contractObject(value, context);
  const rawMissing = contractArray(record["missing"], "readiness.missing");
  const missing: ReadinessRequirement[] = [];
  for (const item of rawMissing) {
    if (item === "site_required" || item === "active_owner_required") {
      missing.push(item);
      continue;
    }
    contractFail("readiness.missing contains an unknown requirement.");
  }
  const ready = record["ready"];
  if (typeof ready !== "boolean") contractFail("readiness.ready must be a boolean.");
  return {
    siteCount: contractCount(record["siteCount"], "siteCount", context),
    activeOwnerCount: contractCount(record["activeOwnerCount"], "activeOwnerCount", context),
    ready,
    missing,
  };
}

export function normalizeOwnerInvitation(value: unknown): OwnerInvitation {
  const context = "owner invitation";
  const record = contractObject(value, context);
  return {
    id: contractText(record, "id", context),
    targetEmail: contractText(record, "targetEmail", context),
    targetRole: contractText(record, "targetRole", context),
    expiresAt: contractTimestamp(record, "expiresAt", context),
    createdAt: contractTimestamp(record, "createdAt", context),
  };
}

export function normalizeOwnerInvitations(value: unknown): OwnerInvitation[] {
  return contractArray(value, "owner invitations").map((item) =>
    normalizeOwnerInvitation(item),
  );
}

/**
 * A just-issued invitation carries the only copy of the raw token. It must be
 * a base64url string so it can never terminate the `#token=` fragment, and it
 * is never logged, stored, or put in a URL query.
 */
export function normalizeCreatedOwnerInvitation(
  value: unknown,
): CreatedOwnerInvitation {
  const context = "created owner invitation";
  const record = contractObject(value, context);
  const token = contractText(record, "token", context);
  if (!/^[A-Za-z0-9_-]+$/.test(token)) {
    contractFail("created owner invitation has a non-base64url token.");
  }
  return { ...normalizeOwnerInvitation(record), token };
}


export function normalizeAdminApplication(value: unknown): AdminApplication {
  const context = "application";
  const record = contractObject(value, context);
  // The technical receipt columns are never part of an Admin answer. If the
  // API ever sends one, the browser refuses the response instead of rendering
  // it.
  for (const forbidden of ["idempotencyKeyHash", "requestFingerprint"]) {
    if (forbidden in record) {
      contractFail(`${context} carries a technical receipt field.`);
    }
  }
  const status = record["status"];
  if (status !== "pending" && status !== "rejected" && status !== "approved") {
    contractFail(`${context} has an unknown status.`);
  }
  const decisionVersion = record["decisionVersion"];
  if (typeof decisionVersion !== "number" || !Number.isInteger(decisionVersion) || decisionVersion < 0) {
    contractFail(`${context} has an invalid decisionVersion.`);
  }
  return {
    id: contractText(record, "id", context),
    fullName: contractText(record, "fullName", context),
    email: contractText(record, "email", context),
    phone: contractText(record, "phone", context),
    gymName: contractText(record, "gymName", context),
    status,
    decisionVersion,
    submittedAt: contractTimestamp(record, "submittedAt", context),
    updatedAt: contractTimestamp(record, "updatedAt", context),
    decidedAt:
      record["decidedAt"] === null || record["decidedAt"] === undefined
        ? null
        : contractTimestamp(record, "decidedAt", context),
    decidedByAuthUserId: contractNullableText(record, "decidedByAuthUserId", context),
  };
}

export function normalizeAdminApplications(value: unknown): AdminApplication[] {
  return contractArray(value, "applications").map((item) => normalizeAdminApplication(item));
}

/**
 * The fields the provisioning state must never carry.
 *
 * The state tells the Admin whether the gym and its protected Owner exist. It
 * never carries credential material, a technical receipt column, the Auth
 * principal id, the membership id, the reserved principal id or an applicant
 * field: those belong in the audit trail, not in the browser.
 */
const FORBIDDEN_PROVISIONING_FIELDS = [
  "password",
  "temporaryPassword",
  "credential",
  "token",
  "idempotencyKeyHash",
  "requestFingerprint",
  "operationFingerprint",
  "authUserId",
  "principalId",
  "reservedPrincipalId",
  "membershipId",
  "fullName",
  "email",
  "phone",
  "gymName",
  "credentialMaterial",
  "providerResponse",
];

function normalizeCredentialDelivery(value: unknown): AdminCredentialDeliveryState | null {
  if (value === null) return null;
  const record = contractObject(value, "credential delivery state");
  const statuses = ["not_started", "pending", "sent", "failed", "unknown", "superseded"];
  if (!statuses.includes(String(record.status))) contractFail("credential delivery state has an unknown status.");
  if (typeof record.generation !== "number" || !Number.isInteger(record.generation) || record.generation < 1) {
    contractFail("credential delivery state has an invalid generation.");
  }
  if (typeof record.canReissue !== "boolean") contractFail("credential delivery state has an invalid reissue flag.");
  const safeFailures = ["AUTH_UPDATE_REJECTED", "AUTH_UPDATE_UNKNOWN", "MAIL_REJECTED", "MAIL_OUTCOME_UNKNOWN", "MAIL_UNAVAILABLE", "CREDENTIAL_SUPERSEDED"];
  const failureCode = record.failureCode;
  if (failureCode !== null && (typeof failureCode !== "string" || !safeFailures.includes(failureCode))) {
    contractFail("credential delivery state has an unsafe failure code.");
  }
  return {
    status: record.status as AdminCredentialDeliveryState["status"],
    generation: record.generation,
    failureCode: failureCode as string | null,
    expiresAt: contractTimestamp(record, "expiresAt", "credential delivery state"),
    canReissue: record.canReissue,
  };
}

export function normalizeAdminProvisioningState(value: unknown): AdminProvisioningState {
  const context = "provisioning state";
  const record = contractObject(value, context);
  for (const forbidden of FORBIDDEN_PROVISIONING_FIELDS) {
    if (forbidden in record) {
      contractFail(`${context} carries a forbidden field.`);
    }
  }
  const status = record["status"];
  if (!(ADMIN_PROVISIONING_STATUSES as readonly unknown[]).includes(status)) {
    contractFail(`${context} has an unknown status.`);
  }
  const stage = record["stage"];
  if (!(ADMIN_PROVISIONING_STAGES as readonly unknown[]).includes(stage)) {
    contractFail(`${context} has an unknown stage.`);
  }
  const attempt = record["attempt"];
  if (typeof attempt !== "number" || !Number.isInteger(attempt) || attempt < 0) {
    contractFail(`${context} has an invalid attempt.`);
  }
  const fence = record["fence"];
  if (typeof fence !== "number" || !Number.isInteger(fence) || fence < 0) {
    contractFail(`${context} has an invalid fence.`);
  }
  const siteCount = record["siteCount"];
  if (typeof siteCount !== "number" || !Number.isInteger(siteCount) || siteCount < 0) {
    contractFail(`${context} has an invalid siteCount.`);
  }
  if (typeof record["ownerCreated"] !== "boolean") {
    contractFail(`${context} has an invalid ownerCreated.`);
  }
  if (typeof record["retryable"] !== "boolean") {
    contractFail(`${context} has an invalid retryable.`);
  }
  if (!("onboardingDelivery" in record)) contractFail(`${context} has no credential delivery state.`);
  const onboardingDelivery = normalizeCredentialDelivery(record["onboardingDelivery"]);
  const leaseExpiresAt = record["leaseExpiresAt"];
  if (leaseExpiresAt !== null && leaseExpiresAt !== undefined) {
    contractTimestamp(record, "leaseExpiresAt", context);
  }
  return {
    operationId: contractText(record, "operationId", context),
    status: status as AdminProvisioningStatus,
    stage: stage as AdminProvisioningStage,
    attempt,
    fence,
    leaseExpiresAt:
      leaseExpiresAt === null || leaseExpiresAt === undefined
        ? null
        : contractText(record, "leaseExpiresAt", context),
    organizationId: contractText(record, "organizationId", context),
    ownerCreated: record["ownerCreated"] as boolean,
    siteCount,
    failureCode: contractNullableText(record, "failureCode", context),
    retryable: record["retryable"] as boolean,
    onboardingDelivery,
    updatedAt: contractTimestamp(record, "updatedAt", context),
  };
}

/**
 * The approval answer.
 *
 * The `provisioning` object is a sibling of the application, not a new key on
 * it: the application normalizer picks a fixed key set, so a nested object
 * would be silently discarded.
 */
export function normalizeAdminApprovalView(value: unknown): AdminApprovalView {
  const context = "approval";
  const record = contractObject(value, context);
  const application = normalizeAdminApplication(record["application"]);
  if (!("provisioning" in record)) {
    contractFail(`${context} has no provisioning state.`);
  }
  const provisioning = record["provisioning"];
  if (provisioning === null) {
    return { application, provisioning: null };
  }
  return { application, provisioning: normalizeAdminProvisioningState(provisioning) };
}


// ---------------------------------------------------------------------------
// Request-body builders — the only place that decides which fields are sent.
//
// `POST   /v1/admin/organizations` accepts name, slug, phone?, email?,
//         currency?, timezone? and rejects unknown keys with 400. Currency is
//         deliberately never sent on create: the API owns the MAD default.
// `PATCH  /v1/admin/organizations/:id` accepts only name, phone, email,
//         currency, timezone — `slug` is immutable.
// `POST   /v1/admin/organizations/:id/sites` accepts name, timezone?.
// `PATCH  /v1/admin/organizations/:id/sites/:siteId` accepts name?, timezone?.
// `POST   /v1/admin/organizations/:id/owner-invitations` accepts exactly {email}.
// ---------------------------------------------------------------------------

export interface CreateOrganizationInput {
  readonly name?: string;
  readonly slug?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly timezone?: string;
}

export interface UpdateOrganizationInput {
  readonly name?: string;
  readonly phone?: string;
  readonly email?: string;
  readonly currency?: string;
  readonly timezone?: string;
}

export interface CreateSiteInput {
  readonly name?: string;
  readonly timezone?: string;
}

export interface UpdateSiteInput {
  readonly name?: string;
  readonly timezone?: string;
}

export const SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const CURRENCY_SHAPE = /^[A-Z]{3}$/;

/**
 * Client-side shape checks are UX only. The NestJS API re-validates
 * everything and stays the authoritative business boundary.
 */
export function adminFormError(message: string): AdminApiError {
  return new AdminApiError(message, 400, "INVALID_ADMIN_INPUT");
}

function trimmed(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function requiredText(value: string | undefined, label: string): string {
  const result = trimmed(value);
  if (result.length === 0) {
    throw adminFormError(`${label} is required.`);
  }
  return result;
}

export function buildCreateOrganizationBody(
  input: CreateOrganizationInput,
): Record<string, unknown> {
  const name = requiredText(input.name, "Organization name");
  const slug = requiredText(input.slug, "Slug");
  if (!SLUG_SHAPE.test(slug) || slug.length > 100) {
    throw adminFormError(
      "Slug must be lowercase letters, numbers, and single hyphens.",
    );
  }
  if (name.length > 150) {
    throw adminFormError("Organization name must be 150 characters or fewer.");
  }
  // Currency is intentionally absent: the API owns the MAD default.
  const body: Record<string, unknown> = { name, slug };
  const phone = trimmed(input.phone);
  if (phone.length > 0) body.phone = phone;
  const email = trimmed(input.email);
  if (email.length > 0) body.email = email;
  const timezone = trimmed(input.timezone);
  if (timezone.length > 0) body.timezone = timezone;
  return body;
}

export function buildUpdateOrganizationBody(
  input: UpdateOrganizationInput,
): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const name = trimmed(input.name);
  if (name.length > 0) body.name = name;
  // phone/email are sent as null when blank so the Admin can clear them.
  const phone = trimmed(input.phone);
  body.phone = phone.length > 0 ? phone : null;
  const email = trimmed(input.email);
  body.email = email.length > 0 ? email : null;
  const currency = trimmed(input.currency);
  if (currency.length > 0) body.currency = currency;
  const timezone = trimmed(input.timezone);
  if (timezone.length > 0) body.timezone = timezone;
  // `phone` and `email` are always present, so the API's "at least one field"
  // rule can never be violated by an update built here.
  return body;
}

export function buildCreateSiteBody(input: CreateSiteInput): Record<string, unknown> {
  const body: Record<string, unknown> = {
    name: requiredText(input.name, "Site name"),
  };
  // Blank timezone is omitted so the API inherits the organization timezone.
  const timezone = trimmed(input.timezone);
  if (timezone.length > 0) body.timezone = timezone;
  return body;
}

export function buildUpdateSiteBody(input: UpdateSiteInput): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  const name = trimmed(input.name);
  if (name.length > 0) body.name = name;
  const timezone = trimmed(input.timezone);
  if (timezone.length > 0) body.timezone = timezone;
  if (Object.keys(body).length === 0) {
    throw adminFormError("Provide at least one field to update.");
  }
  return body;
}

/** The invitation endpoint accepts exactly one key. */
export function buildOwnerInvitationBody(email: string): { email: string } {
  return { email: requiredText(email, "Owner email") };
}

// ---------------------------------------------------------------------------
// Endpoint wrappers — the only place that builds an Admin path.
// ---------------------------------------------------------------------------

export const ADMIN_ORGANIZATIONS_PATH = "/v1/admin/organizations";

export const ADMIN_APPLICATIONS_PATH = "/admin/applications";

export function adminOrganizationPath(organizationId: string): string {
  return `${ADMIN_ORGANIZATIONS_PATH}/${encodeURIComponent(organizationId)}`;
}

export function adminSitePath(organizationId: string, siteId: string): string {
  return `${adminOrganizationPath(organizationId)}/sites/${encodeURIComponent(siteId)}`;
}

export async function listAdminOrganizations(
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization[]> {
  return normalizeAdminOrganizations(
    await requestAdminApi<unknown>(ADMIN_ORGANIZATIONS_PATH, deps),
  );
}

export async function getAdminOrganization(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization> {
  return normalizeAdminOrganization(
    await requestAdminApi<unknown>(adminOrganizationPath(organizationId), deps),
  );
}

export async function createAdminOrganization(
  input: CreateOrganizationInput,
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization> {
  return normalizeAdminOrganization(
    await requestAdminApi<unknown>(ADMIN_ORGANIZATIONS_PATH, {
      ...deps,
      method: "POST",
      body: buildCreateOrganizationBody(input),
    }),
  );
}

export async function updateAdminOrganization(
  organizationId: string,
  input: UpdateOrganizationInput,
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization> {
  return normalizeAdminOrganization(
    await requestAdminApi<unknown>(adminOrganizationPath(organizationId), {
      ...deps,
      method: "PATCH",
      body: buildUpdateOrganizationBody(input),
    }),
  );
}

export async function listAdminSites(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminSite[]> {
  return normalizeAdminSites(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/sites`,
      deps,
    ),
  );
}

export async function createAdminSite(
  organizationId: string,
  input: CreateSiteInput,
  deps: AdminRequestDependencies = {},
): Promise<AdminSite> {
  return normalizeAdminSite(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/sites`,
      { ...deps, method: "POST", body: buildCreateSiteBody(input) },
    ),
  );
}

export async function updateAdminSite(
  organizationId: string,
  siteId: string,
  input: UpdateSiteInput,
  deps: AdminRequestDependencies = {},
): Promise<AdminSite> {
  return normalizeAdminSite(
    await requestAdminApi<unknown>(adminSitePath(organizationId, siteId), {
      ...deps,
      method: "PATCH",
      body: buildUpdateSiteBody(input),
    }),
  );
}

export async function getAdminOrganizationReadiness(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<OrganizationReadiness> {
  return normalizeOrganizationReadiness(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/readiness`,
      deps,
    ),
  );
}

export async function activateAdminOrganization(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization> {
  return normalizeAdminOrganization(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/activate`,
      { ...deps, method: "POST" },
    ),
  );
}

export async function suspendAdminOrganization(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminOrganization> {
  return normalizeAdminOrganization(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/suspend`,
      { ...deps, method: "POST" },
    ),
  );
}

export async function listPendingOwnerInvitations(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<OwnerInvitation[]> {
  return normalizeOwnerInvitations(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/owner-invitations`,
      deps,
    ),
  );
}

export async function issueOwnerInvitation(
  organizationId: string,
  email: string,
  deps: AdminRequestDependencies = {},
): Promise<CreatedOwnerInvitation> {
  return normalizeCreatedOwnerInvitation(
    await requestAdminApi<unknown>(
      `${adminOrganizationPath(organizationId)}/owner-invitations`,
      { ...deps, method: "POST", body: buildOwnerInvitationBody(email) },
    ),
  );
}

export async function revokeOwnerInvitation(
  invitationId: string,
  deps: AdminRequestDependencies = {},
): Promise<void> {
  await requestAdminApi<unknown>(
    `/v1/admin/owner-invitations/${encodeURIComponent(invitationId)}/revoke`,
    { ...deps, method: "POST" },
  );
}

// ---------------------------------------------------------------------------
// Server-side composition
//
// There is deliberately no aggregate `/v1/admin/organizations-summary`
// endpoint. The small Wave-1 dataset is composed from the existing calls.
// ---------------------------------------------------------------------------


/**
 * One page of the application review queue.
 *
 * `total` is the number of applications the filter matches, not the number of
 * rows in this page, so the browser can tell "there is nothing more" from
 * "this page is the last one" and can offer real pagination.
 */
export interface AdminApplicationPage {
  readonly applications: readonly AdminApplication[];
  readonly total: number;
}

export function normalizeAdminApplicationPage(value: unknown): AdminApplicationPage {
  const context = "application page";
  const record = contractObject(value, context);
  const applications = contractArray(record["applications"], context).map((item) =>
    normalizeAdminApplication(item),
  );
  const total = record["total"];
  if (typeof total !== "number" || !Number.isInteger(total) || total < 0) {
    contractFail(`${context} has an invalid total.`);
  }
  return { applications, total };
}

export async function listAdminApplications(
  status: string = "pending",
  limit: number = 20,
  offset: number = 0,
  deps: AdminRequestDependencies = {},
): Promise<AdminApplicationPage> {
  const query = `?status=${encodeURIComponent(status)}&limit=${limit}&offset=${offset}`;
  return normalizeAdminApplicationPage(
    await requestAdminApi<unknown>(`${ADMIN_APPLICATIONS_PATH}${query}`, deps),
  );
}

export async function getAdminApplication(
  id: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminApplication> {
  return normalizeAdminApplication(
    await requestAdminApi<unknown>(
      `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}`,
      deps,
    ),
  );
}

/**
 * Reject one application.
 *
 * The expected decision version is mandatory. It is the optimistic concurrency
 * token of the decision: without it a stale Admin could decide an application
 * another Admin already decided, so the request is never sent without one.
 */
export async function rejectAdminApplication(
  id: string,
  decisionVersion: number,
  deps: AdminRequestDependencies = {},
): Promise<AdminApplication> {
  return normalizeAdminApplication(
    await requestAdminApi<unknown>(
      `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/reject`,
      {
        ...deps,
        method: "POST",
        body: { decisionVersion },
      },
    ),
  );
}

// ---------------------------------------------------------------------------
// Approval and provisioning (GYM-78)
//
// The approval commands extend the same unversioned application family. The
// organization, the principal, the role, the status and the site fields are
// never sent: they are server-owned.
// ---------------------------------------------------------------------------

export const ADMIN_APPLICATION_APPROVE_SEGMENT = "approve";
export const ADMIN_APPLICATION_PROVISIONING_SEGMENT = "provisioning";
export const ADMIN_APPLICATION_RETRY_SEGMENT = "retry";
export const ADMIN_APPLICATION_CREDENTIAL_REISSUE_SEGMENT = "credential/reissue";

export function adminApplicationApprovePath(id: string): string {
  return `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/${ADMIN_APPLICATION_APPROVE_SEGMENT}`;
}

export function adminApplicationProvisioningPath(id: string): string {
  return `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/${ADMIN_APPLICATION_PROVISIONING_SEGMENT}`;
}

export function adminApplicationRetryPath(id: string): string {
  return `${adminApplicationProvisioningPath(id)}/${ADMIN_APPLICATION_RETRY_SEGMENT}`;
}

export function adminApplicationCredentialReissuePath(id: string): string {
  return `${ADMIN_APPLICATIONS_PATH}/${encodeURIComponent(id)}/${ADMIN_APPLICATION_CREDENTIAL_REISSUE_SEGMENT}`;
}

/**
 * The approve body is exactly one key.
 *
 * The expected decision version is the optimistic concurrency token of the
 * decision. Nothing else is accepted: the server owns the organization, the
 * principal, the role, the status and the site fields.
 */
export function buildApproveApplicationBody(decisionVersion: number): {
  decisionVersion: number;
} {
  if (!Number.isSafeInteger(decisionVersion) || decisionVersion < 0) {
    throw adminFormError("The decision version is missing.");
  }
  return { decisionVersion };
}

/**
 * Approve one application and provision its gym.
 *
 * The answer carries the recorded application and the recorded provisioning
 * state. A replayed command is not an error: it returns the recorded
 * outcome.
 */
export async function approveAdminApplication(
  id: string,
  decisionVersion: number,
  deps: AdminRequestDependencies = {},
): Promise<AdminApprovalView> {
  return normalizeAdminApprovalView(
    await requestAdminApi<unknown>(adminApplicationApprovePath(id), {
      ...deps,
      method: "POST",
      body: buildApproveApplicationBody(decisionVersion),
    }),
  );
}

/** Read the provisioning state of one application. */
export async function getAdminApplicationProvisioning(
  id: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminApprovalView> {
  return normalizeAdminApprovalView(
    await requestAdminApi<unknown>(adminApplicationProvisioningPath(id), deps),
  );
}

/**
 * Resume the provisioning operation of one application.
 *
 * It is an explicit Admin recovery command, never an automatic resubmit: the
 * page refresh, a replayed approve command and a timer never call it.
 */
export async function retryAdminApplicationProvisioning(
  id: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminApprovalView> {
  return normalizeAdminApprovalView(
    await requestAdminApi<unknown>(adminApplicationRetryPath(id), {
      ...deps,
      method: "POST",
    }),
  );
}

/** Explicitly rotate the temporary Owner credential; never resends a prior password. */
export async function reissueAdminApplicationCredential(
  id: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminApprovalView> {
  return normalizeAdminApprovalView(
    await requestAdminApi<unknown>(adminApplicationCredentialReissuePath(id), {
      ...deps,
      method: "POST",
    }),
  );
}

export interface AdminOrganizationOverview {
  readonly organization: AdminOrganization;
  readonly sites: readonly AdminSite[] | null;
  readonly readiness: OrganizationReadiness | null;
  readonly invitations: readonly OwnerInvitation[] | null;
  readonly partialFailureMessage: string | null;
}

export type AdminOverviewState =
  | { readonly kind: "loaded"; readonly overviews: readonly AdminOrganizationOverview[] }
  | { readonly kind: "unavailable"; readonly message: string };

export type AdminWorkspaceState =
  | {
      readonly kind: "loaded";
      readonly workspace: {
        readonly organization: AdminOrganization;
        readonly sites: readonly AdminSite[];
        readonly readiness: OrganizationReadiness;
        readonly invitations: readonly OwnerInvitation[];
      };
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "unavailable"; readonly message: string };

/**
 * A captured sub-request keeps both the safe Admin message and the preserved
 * HTTP status, so callers classify on `status`/`code` instead of on prose.
 */
type CapturedFailure = {
  readonly ok: false;
  readonly message: string;
  readonly status: number;
};

type Captured<T> = { readonly ok: true; readonly value: T } | CapturedFailure;

/**
 * Narrow a heterogeneous set of captured sub-requests down to their failures,
 * keeping each failure's preserved status alongside its safe message.
 */
function capturedFailures(...results: readonly Captured<unknown>[]): CapturedFailure[] {
  return results.filter((result) => !result.ok);
}

async function capture<T>(run: () => Promise<T>): Promise<Captured<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return {
      ok: false,
      message: adminApiErrorMessage(error),
      status: error instanceof AdminApiError ? error.status : 0,
    };
  }
}

async function mapWithConcurrency<TItem, TResult>(
  items: readonly TItem[],
  limit: number,
  run: (item: TItem) => Promise<TResult>,
): Promise<TResult[]> {
  const results: TResult[] = new Array(items.length);
  let cursor = 0;
  const workerCount = Math.max(1, Math.min(limit, items.length));
  const workers = Array.from({ length: workerCount }, async () => {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await run(items[index] as TItem);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Compose the organization list with each organization's site count, Owner
 * state and readiness. A failure inside one row degrades that row only; a
 * failure of the organization list itself is reported as `unavailable` and is
 * never rendered as an empty list.
 */
export async function loadAdminOrganizationOverviews(
  deps: AdminRequestDependencies = {},
): Promise<AdminOverviewState> {
  const organizations = await capture(() => listAdminOrganizations(deps));
  if (!organizations.ok) {
    return { kind: "unavailable", message: organizations.message };
  }

  const overviews = await mapWithConcurrency(
    organizations.value,
    ADMIN_OVERVIEW_CONCURRENCY,
    async (organization) => {
      // Deliberately sequential, not Promise.all. Three concurrent requests per
      // organization multiplied the worker bound by three and was the larger half
      // of the DEV pool exhaustion. Running them in order keeps the in-flight
      // count equal to ADMIN_OVERVIEW_CONCURRENCY while preserving the same
      // per-call failure isolation: `capture` still turns one failed subrequest
      // into a null field plus a partial message instead of failing the row.
      const sites = await capture(() => listAdminSites(organization.id, deps));
      const readiness = await capture(() =>
        getAdminOrganizationReadiness(organization.id, deps),
      );
      const invitations = await capture(() =>
        listPendingOwnerInvitations(organization.id, deps),
      );
      const failures = capturedFailures(sites, readiness, invitations).map(
        (failure) => failure.message,
      );
      return {
        organization,
        sites: sites.ok ? sites.value : null,
        readiness: readiness.ok ? readiness.value : null,
        invitations: invitations.ok ? invitations.value : null,
        partialFailureMessage:
          failures.length > 0 ? `Some details are unavailable: ${failures[0]}` : null,
      } satisfies AdminOrganizationOverview;
    },
  );

  return { kind: "loaded", overviews };
}

/**
 * Compose one organization's onboarding workspace. A `GET` of a malformed or
 * missing id is rejected by the API as 400 "Invalid identifier" or 404, and
 * both mean "no such organization" for a read.
 */
export async function loadAdminOrganizationWorkspace(
  organizationId: string,
  deps: AdminRequestDependencies = {},
): Promise<AdminWorkspaceState> {
  const [organization, sites, readiness, invitations] = await Promise.all([
    capture(() => getAdminOrganization(organizationId, deps)),
    capture(() => listAdminSites(organizationId, deps)),
    capture(() => getAdminOrganizationReadiness(organizationId, deps)),
    capture(() => listPendingOwnerInvitations(organizationId, deps)),
  ]);

  if (!organization.ok) {
    if (isMissingOrganizationStatus(organization.status)) {
      return { kind: "not_found" };
    }
    return { kind: "unavailable", message: organization.message };
  }
  if (!sites.ok || !readiness.ok || !invitations.ok) {
    const failed = capturedFailures(sites, readiness, invitations)[0];
    return { kind: "unavailable", message: failed?.message ?? UNAVAILABLE_MESSAGE };
  }

  return {
    kind: "loaded",
    workspace: {
      organization: organization.value,
      sites: sites.value,
      readiness: readiness.value,
      invitations: invitations.value,
    },
  };
}

/**
 * Does this status mean "no such organization" for a read?
 *
 * The API rejects a malformed id with 400 and an unknown id with 404. Both are
 * a definitive absence, not an outage, so both render the not-found state. This
 * is decided on the HTTP status alone — the shared transport intentionally
 * discards backend message text, and matching on server prose would both break
 * and let a wording change silently flip an authorization-adjacent branch.
 */
function isMissingOrganizationStatus(status: number): boolean {
  return status === 404 || status === 400;
}

// ---------------------------------------------------------------------------
// Presentation helpers (pure)
// ---------------------------------------------------------------------------

export function formatAdminLifecycleStatus(status: OrganizationStatus): string {
  return status.charAt(0).toUpperCase() + status.slice(1);
}

export function describeAdminSiteState(siteCount: number): string {
  if (siteCount === 1) return "1 site";
  return `${siteCount} sites`;
}

export type AdminOwnerState =
  | { readonly kind: "owner_ready"; readonly label: string }
  | { readonly kind: "owner_multiple"; readonly label: string; readonly count: number }
  | { readonly kind: "invitation_pending"; readonly label: string; readonly targetEmail: string }
  | { readonly kind: "no_owner"; readonly label: string };

export function describeAdminOwnerState(
  readiness: OrganizationReadiness,
  invitations: readonly OwnerInvitation[],
): AdminOwnerState {
  if (readiness.activeOwnerCount === 1) {
    return { kind: "owner_ready", label: "Owner active" };
  }
  if (readiness.activeOwnerCount > 1) {
    return {
      kind: "owner_multiple",
      label: `${readiness.activeOwnerCount} active Owners`,
      count: readiness.activeOwnerCount,
    };
  }
  const pending = invitations[0];
  if (pending) {
    return {
      kind: "invitation_pending",
      label: "Invitation pending",
      targetEmail: pending.targetEmail,
    };
  }
  return { kind: "no_owner", label: "No Owner yet" };
}

export type AdminSetupState = {
  readonly ready: boolean;
  readonly label: string;
  readonly requirements: readonly string[];
};

export function describeReadinessRequirement(
  requirement: ReadinessRequirement,
  activeOwnerCount: number,
): string {
  if (requirement === "site_required") return "Add at least one site.";
  if (activeOwnerCount === 0) {
    return "Issue an Owner invitation and have the Owner accept it.";
  }
  return `Exactly one active Owner is required; ${activeOwnerCount} are present.`;
}

export function describeAdminSetupState(
  readiness: OrganizationReadiness,
): AdminSetupState {
  return {
    ready: readiness.ready,
    label: readiness.ready
      ? "Ready to activate"
      : `${readiness.missing.length} requirement${readiness.missing.length === 1 ? "" : "s"} left`,
    requirements: readiness.missing.map((requirement) =>
      describeReadinessRequirement(requirement, readiness.activeOwnerCount),
    ),
  };
}

/** The API only accepts activate from provisioning/suspended and suspend from active. */
export function adminLifecycleCommands(
  status: OrganizationStatus,
): readonly ("activate" | "suspend")[] {
  return status === "active" ? ["suspend"] : ["activate"];
}

/**
 * UX-only gate. The API re-checks readiness inside the activate transaction and
 * remains the authority; this just avoids offering a command that would 409.
 */
export function canRequestAdminActivation(
  status: OrganizationStatus,
  readiness: OrganizationReadiness,
): boolean {
  return status !== "active" && readiness.ready;
}

export function formatAdminTimestamp(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Unknown";
  return `${date.toISOString().replace("T", " ").slice(0, 16)} UTC`;
}

// ---------------------------------------------------------------------------
// Error mapping
// ---------------------------------------------------------------------------

export function isAdminSessionFailure(error: unknown): boolean {
  return error instanceof AdminApiError && error.status === 401;
}

/**
 * The HTTP status of an Admin failure, or 0 when the request never reached the
 * API.
 *
 * The status is what separates a genuinely missing application (404) from a
 * denied request (403) and from a service failure (5xx). An outage must never
 * be reported as "not found".
 */
export function adminApiErrorStatus(error: unknown): number {
  return error instanceof AdminApiError ? error.status : 0;
}

/**
 * The typed reason of an approval conflict, or null.
 *
 * The classification is on the sanitized code only: the backend message text
 * is never parsed.
 */
export function adminApprovalConflictReason(error: unknown): AdminApprovalConflictCode | null {
  return error instanceof AdminApprovalConflictError ? error.reason : null;
}

/**
 * Safe, non-technical message for an Admin.
 *
 * Derived entirely from the preserved HTTP status and sanitized application
 * code. Backend message text is never echoed: the shared transport discards it,
 * so every message here is a fixed string chosen in this file. Nothing includes
 * the request body, a token, the `Authorization` value, the bypass secret or the
 * API base URL.
 */
export function adminApiErrorMessage(error: unknown): string {
  if (error instanceof AdminContractError) {
    return "Gymtrack returned data Admin could not read. Please try again shortly.";
  }
  if (error instanceof AdminApprovalConflictError) {
    return error.message;
  }
  if (error instanceof AdminApiError) {
    if (error.status === 401) return "Your session has expired. Sign in again to continue.";
    if (error.status === 403) return "Your Platform Admin access is no longer active.";
    if (error.code === "CREDENTIAL_RECONCILIATION_REQUIRED") {
      return "Credential state could not be confirmed. The Owner remains locked; review the Auth state before issuing another credential.";
    }
    if (error.code === "CREDENTIAL_DELIVERY_IN_PROGRESS") {
      return "A credential attempt is still in progress. Refresh this page and review its delivery state before trying again.";
    }
    if (error.status === 409) return LIFECYCLE_CONFLICT_MESSAGE;
    if (error.status === 400 || error.status === 404) return GENERIC_REQUEST_MESSAGE;
    if (error.status >= 500) return UNAVAILABLE_MESSAGE;
    return GENERIC_REQUEST_MESSAGE;
  }
  return GENERIC_REQUEST_MESSAGE;
}
