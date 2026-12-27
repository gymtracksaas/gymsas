import "server-only";

import { cache } from "react";

import { REAUTHENTICATE_PATH } from "../auth/auth-flow.ts";
import { getCredentialOnboarding, type CredentialOnboardingStatus } from "./credential-onboarding.ts";
import { getMeContext, type MeContext } from "./me-context.ts";

export type WorkspaceBootstrap =
  | { kind: "ready"; context: MeContext }
  | { kind: "credential_required"; status: CredentialOnboardingStatus }
  | { kind: "first_site_required" }
  | { kind: "denied" }
  | { kind: "unauthenticated" }
  | { kind: "session_invalidated" }
  | { kind: "unavailable"; onboardingVerified?: true };

export const SESSION_INVALIDATED_REAUTH_PATH = REAUTHENTICATE_PATH;

export function isSessionInvalidated(
  bootstrap: WorkspaceBootstrap,
): bootstrap is Extract<WorkspaceBootstrap, { kind: "session_invalidated" }> {
  return bootstrap.kind === "session_invalidated";
}

export async function resolveWorkspaceBootstrap(
  loadContext: typeof getMeContext,
  loadOnboarding: typeof getCredentialOnboarding,
  checkOnboardingDuringContextOutage = false,
): Promise<WorkspaceBootstrap> {
  const context = await loadContext();
  if (!context.ok) {
    if (context.code === "SESSION_INVALIDATED" || context.reauthenticate) {
      return { kind: "session_invalidated" };
    }
    if (context.reason === "forbidden") {
      if (!context.code) return { kind: "denied" };
    } else if (context.reason !== "unavailable" || !checkOnboardingDuringContextOutage) {
      return { kind: context.reason };
    }
  } else if (!context.context.organizations.some(
    ({ role, status }) => role === "owner" && status === "provisioning",
  )) {
    return { kind: "ready", context: context.context };
  }

  const onboarding = await loadOnboarding();
  if (onboarding.kind === "unauthenticated") return { kind: "session_invalidated" };
  if (onboarding.kind !== "loaded") return onboarding;
  const { status } = onboarding;
  if (status.nextStep === "create_first_site") return { kind: "first_site_required" };
  if (status.credentialState !== "none" && status.credentialState !== "completed") {
    return { kind: "credential_required", status };
  }
  if (context.ok) return { kind: "ready", context: context.context };
  if (context.reason === "unavailable") return { kind: "unavailable", onboardingVerified: true };
  return { kind: "denied" };
}

export const getWorkspaceBootstrap = cache((checkOnboardingDuringContextOutage = false) =>
  resolveWorkspaceBootstrap(getMeContext, getCredentialOnboarding, checkOnboardingDuringContextOutage),
);

export const getWorkspaceOutageBootstrap = cache(() =>
  resolveWorkspaceBootstrap(
    async () => ({ ok: false, reason: "unavailable" }),
    getCredentialOnboarding,
    true,
  ),
);
