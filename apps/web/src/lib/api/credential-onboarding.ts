import { tryRequestGymtrackApi, requestGymtrackApi, GymtrackApiError } from "./server-api.ts";

const CREDENTIAL_ONBOARDING_PATH = "/v1/me/onboarding";
const PASSWORD_CHANGE_PATH = "/v1/me/password-change";
const PASSWORD_CHANGE_RESUME_PATH = "/v1/me/password-change/resume";

export type CredentialOnboardingState =
  | "change_required"
  | "expired"
  | "revoked"
  | "superseded"
  | "completed"
  | "none";

export interface CredentialOnboardingStatus {
  readonly credentialState: CredentialOnboardingState;
  readonly canChangePassword: boolean;
  readonly nextStep: "change_password" | "reconcile_password_change" | "await_admin_reissue" | "create_first_site" | "workspace";
  readonly expiresAt: string | null;
}

export type CredentialOnboardingResult =
  | { readonly kind: "loaded"; readonly status: CredentialOnboardingStatus }
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "unavailable" };

export function normalizeStatus(value: unknown): CredentialOnboardingStatus | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const states: CredentialOnboardingState[] = ["change_required", "expired", "revoked", "superseded", "completed", "none"];
  const steps = ["change_password", "reconcile_password_change", "await_admin_reissue", "create_first_site", "workspace"] as const;
  if (!states.includes(record.credentialState as CredentialOnboardingState)) return null;
  if (typeof record.canChangePassword !== "boolean") return null;
  if (!steps.includes(record.nextStep as (typeof steps)[number])) return null;
  if (record.expiresAt !== null && typeof record.expiresAt !== "string") return null;
  return {
    credentialState: record.credentialState as CredentialOnboardingState,
    canChangePassword: record.canChangePassword,
    nextStep: record.nextStep as CredentialOnboardingStatus["nextStep"],
    expiresAt: record.expiresAt as string | null,
  };
}

export async function getCredentialOnboarding(): Promise<CredentialOnboardingResult> {
  const result = await tryRequestGymtrackApi<unknown>(CREDENTIAL_ONBOARDING_PATH);
  if (!result.ok) {
    return result.error.kind === "unauthenticated"
      ? { kind: "unauthenticated" }
      : { kind: "unavailable" };
  }
  const status = normalizeStatus(result.data);
  return status ? { kind: "loaded", status } : { kind: "unavailable" };
}

export type PasswordChangeActionResult =
  | { readonly kind: "changed"; readonly sessionValidAfter?: number }
  | { readonly kind: "expired" | "rejected" | "reconciliation_required" | "sign_in" | "blocked" | "unavailable"; readonly code: string | null; readonly status: number | null };

const SAFE_CODES = new Set([
  "PASSWORD_CHANGE_EXPIRED", "PASSWORD_CHANGE_REJECTED", "PASSWORD_POLICY_REJECTED",
  "INVALID_PASSWORD_CHANGE", "CREDENTIAL_RECONCILIATION_REQUIRED",
  "SESSION_REVOCATION_UNCONFIRMED", "PASSWORD_CHANGE_NOT_APPLIED",
  "PASSWORD_CHANGE_NOT_REQUIRED", "PASSWORD_CHANGE_ALREADY_COMPLETED",
  "CREDENTIAL_SUPERSEDED", "CREDENTIAL_REVOKED", "STAFF_NOT_ELIGIBLE",
  "SESSION_INVALIDATED", "NO_SESSION", "API_URL_UNCONFIGURED", "NETWORK_FAILURE", "MALFORMED_RESPONSE",
]);

/** Safe relay result: no provider messages, request data or arbitrary codes. */
export async function submitPasswordChange(
  mode: "change" | "resume",
  newPassword?: unknown,
  send: typeof requestGymtrackApi = requestGymtrackApi,
): Promise<PasswordChangeActionResult> {
  if (mode === "change" && (typeof newPassword !== "string" || newPassword.length < 8 || newPassword.length > 72)) {
    return { kind: "rejected", code: "PASSWORD_POLICY_REJECTED", status: 400 };
  }
  try {
    const result = await send<{ changed?: unknown; sessionValidAfter?: unknown }>(mode === "resume" ? PASSWORD_CHANGE_RESUME_PATH : PASSWORD_CHANGE_PATH, {
      method: "POST", body: mode === "resume" ? {} : { newPassword },
    });
    if (result?.changed !== true) {
      return { kind: "unavailable", code: "MALFORMED_RESPONSE", status: 502 };
    }
    const sessionValidAfter =
      typeof result.sessionValidAfter === "number" &&
      Number.isSafeInteger(result.sessionValidAfter) &&
      result.sessionValidAfter > 0
        ? result.sessionValidAfter
        : undefined;
    return sessionValidAfter !== undefined
      ? { kind: "changed", sessionValidAfter }
      : { kind: "changed" };
  } catch (error) {
    const code = error instanceof GymtrackApiError && SAFE_CODES.has(error.code ?? "") ? error.code! : null;
    const status = error instanceof GymtrackApiError ? error.status : null;
    const kind = code === "PASSWORD_CHANGE_EXPIRED" ? "expired"
      : status === 401 ? "sign_in"
      : status === 400 ? "rejected"
      : code === "CREDENTIAL_RECONCILIATION_REQUIRED" || code === "SESSION_REVOCATION_UNCONFIRMED" || code === "PASSWORD_CHANGE_NOT_APPLIED" ? "reconciliation_required"
      : status === 403 || status === 409 ? "blocked" : "unavailable";
    return { kind, code, status };
  }
}
