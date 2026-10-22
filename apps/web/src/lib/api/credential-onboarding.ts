import { tryRequestGymtrackApi } from "./server-api.ts";

export const CREDENTIAL_ONBOARDING_PATH = "/v1/me/onboarding";
export const PASSWORD_CHANGE_PATH = "/v1/me/password-change";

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
  readonly nextStep: "change_password" | "await_admin_reissue" | "create_first_site" | "workspace";
  readonly expiresAt: string | null;
}

export type CredentialOnboardingResult =
  | { readonly kind: "loaded"; readonly status: CredentialOnboardingStatus }
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "unavailable" };

function normalizeStatus(value: unknown): CredentialOnboardingStatus | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const states: CredentialOnboardingState[] = ["change_required", "expired", "revoked", "superseded", "completed", "none"];
  const steps = ["change_password", "await_admin_reissue", "create_first_site", "workspace"] as const;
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
