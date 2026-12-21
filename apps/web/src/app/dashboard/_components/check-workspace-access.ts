"use server";

import { cookies } from "next/headers";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { normalizeAccessFingerprint } from "@/lib/api/me-context";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import type { AccessCheckResult } from "@/lib/auth/workspace-resume";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseAccessCheck(value: unknown) {
  if (!value || typeof value !== "object") throw new Error("Invalid access check");
  const { organizationId, accessFingerprint } = value as { organizationId?: unknown; accessFingerprint?: unknown };
  const fingerprint = normalizeAccessFingerprint(accessFingerprint);
  if (typeof organizationId !== "string" || !UUID.test(organizationId) || !fingerprint) throw new Error("Invalid access check");
  return { organizationId: organizationId.toLowerCase(), accessFingerprint: fingerprint };
}

export async function checkWorkspaceAccess(organizationId: unknown, revision: unknown): Promise<AccessCheckResult> {
  if (typeof organizationId !== "string" || !UUID.test(organizationId)) return { kind: "denied" };
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return { kind: "changed" };
  const result = await createCustomerApiRequester().lookup({
    path: "/access-check", organizationId, validateResponse: parseAccessCheck,
  });
  if (result.ok) return { kind: "valid", ...result.data };
  if (result.failure === "unauthenticated") return { kind: "reauthenticate" };
  return result.failure === "unavailable" ? { kind: "unavailable" } : { kind: "denied" };
}
