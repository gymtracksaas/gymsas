import {
  tryRequestGymtrackApi,
  type GymtrackApiAuth,
  type GymtrackApiError,
  type GymtrackApiFetcher,
} from "./server-api.ts";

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

export class AdminContractError extends AdminApiError {
  constructor(message: string) {
    super(message, 502, "ADMIN_CONTRACT_MISMATCH");
    this.name = "AdminContractError";
  }
}

const ADMIN_APPROVAL_CONFLICT_CODES = [
  "APPLICATION_DECISION_STALE",
  "APPLICATION_ALREADY_DECIDED",
  "APPROVAL_IN_PROGRESS",
  "APPROVAL_RECONCILIATION_REQUIRED",
  "APPROVAL_HELD",
] as const;

export type AdminApprovalConflictCode = (typeof ADMIN_APPROVAL_CONFLICT_CODES)[number];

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

const LIFECYCLE_CONFLICT_MESSAGE =
  "That change conflicts with the organization's current setup. Review the readiness requirements and try again.";

export type AdminFetch = GymtrackApiFetcher;

export type AdminAuthSnapshot = GymtrackApiAuth;

export interface AdminRequestDependencies {
  readonly fetcher?: AdminFetch;
  readonly resolveAuth?: () => Promise<AdminAuthSnapshot>;
}

export interface AdminCallOptions extends AdminRequestDependencies {
  readonly method?: string;
  readonly body?: unknown;
}

function adminErrorFromTransport(error: GymtrackApiError): AdminApiError {
  const status = error.status;
  if (error.kind === "unauthenticated" || status === 401) {
    return new AdminApiError("Sign in to continue.", 401, error.code ?? "UNAUTHENTICATED");
  }
  if (status === 403) {
    return new AdminApiError("Your Platform Admin access is no longer active.", 403, error.code);
  }
  if (status === 409 && isAdminApprovalConflictCode(error.code)) {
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

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

export function contractFail(message: string): never {
  throw new AdminContractError(`Unexpected Gymtrack Admin data: ${message}`);
}

export function contractObject(value: unknown, context: string): Record<string, unknown> {
  const record = asRecord(value);
  if (record === null) contractFail(`${context} must be an object.`);
  return record;
}

export function contractArray(value: unknown, context: string): unknown[] {
  if (!Array.isArray(value)) contractFail(`${context} must be an array.`);
  return value;
}

export function contractText(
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

export function contractTimestamp(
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

export function contractNullableText(
  record: Record<string, unknown>,
  key: string,
  context: string,
): string | null {
  const value = record[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") contractFail(`${context} has a non-string "${key}".`);
  return value;
}

export function contractCount(
  value: unknown,
  key: string,
  context: string,
): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    contractFail(`${context} has a non-integer "${key}".`);
  }
  return value;
}

export const SLUG_SHAPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function adminFormError(message: string): AdminApiError {
  return new AdminApiError(message, 400, "INVALID_ADMIN_INPUT");
}

export function trimmed(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

export function requiredText(value: string | undefined, label: string): string {
  const result = trimmed(value);
  if (result.length === 0) {
    throw adminFormError(`${label} is required.`);
  }
  return result;
}

export const ADMIN_ORGANIZATIONS_PATH = "/v1/admin/organizations";

export function adminOrganizationPath(organizationId: string): string {
  return `${ADMIN_ORGANIZATIONS_PATH}/${encodeURIComponent(organizationId)}`;
}

export function isAdminSessionFailure(error: unknown): boolean {
  return error instanceof AdminApiError && error.status === 401;
}

export function adminApiErrorStatus(error: unknown): number {
  return error instanceof AdminApiError ? error.status : 0;
}

export function adminApprovalConflictReason(error: unknown): AdminApprovalConflictCode | null {
  return error instanceof AdminApprovalConflictError ? error.reason : null;
}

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
