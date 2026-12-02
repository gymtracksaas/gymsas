import "server-only";

import { cache } from "react";

import { getCredentialOnboarding, type CredentialOnboardingStatus } from "./credential-onboarding.ts";
import { getMeContext, type MeContext } from "./me-context.ts";

export type WorkspaceBootstrap =
  | { kind: "ready"; context: MeContext }
  | { kind: "credential_required"; status: CredentialOnboardingStatus }
  | { kind: "first_site_required" }
  | { kind: "denied" }
  | { kind: "unauthenticated" }
  | { kind: "session_invalidated" }
  | { kind: "unavailable" };

export async function resolveWorkspaceBootstrap(
  loadContext: typeof getMeContext,
  loadOnboarding: typeof getCredentialOnboarding,
): Promise<WorkspaceBootstrap> {
  const context = await loadContext();
  if (!context.ok) {
    if (context.code === "SESSION_INVALIDATED" || context.reauthenticate) {
      return { kind: "session_invalidated" };
    }
    if (context.reason !== "forbidden") return { kind: context.reason };
    if (!context.code) return { kind: "denied" };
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
  return context.ok ? { kind: "ready", context: context.context } : { kind: "denied" };
}

export const getWorkspaceBootstrap = cache(() =>
  resolveWorkspaceBootstrap(getMeContext, getCredentialOnboarding),
);
