import {
  tryRequestGymtrackApi,
  requestGymtrackApi,
  GymtrackApiError,
} from "./server-api.ts";

export const FIRST_SITE_PATH = "/owner/onboarding/first-site";
export type FirstSiteStatus =
  | { state: "ready"; timezone: string }
  | { state: "completed"; siteId: string }
  | {
      state: "blocked";
      reason: "hold" | "owner_count" | "site_exists" | "already_completed";
    };

export function normalizeFirstSite(value: unknown): FirstSiteStatus | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (
    row.state === "ready" &&
    typeof row.timezone === "string" &&
    row.timezone.length > 0
  )
    return { state: "ready", timezone: row.timezone };
  if (
    row.state === "completed" &&
    typeof row.siteId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      row.siteId,
    )
  )
    return { state: "completed", siteId: row.siteId };
  if (
    row.state === "blocked" &&
    ["hold", "owner_count", "site_exists", "already_completed"].includes(
      row.reason as string,
    )
  )
    return {
      state: "blocked",
      reason: row.reason as Extract<
        FirstSiteStatus,
        { state: "blocked" }
      >["reason"],
    };
  return null;
}

export async function getFirstSite(send: typeof tryRequestGymtrackApi = tryRequestGymtrackApi) {
  const result = await send<unknown>(FIRST_SITE_PATH);
  if (!result.ok) {
    if (result.error.status === 403) {
      const credentialReview = ["PASSWORD_CHANGE_REQUIRED", "PASSWORD_CHANGE_EXPIRED", "CREDENTIAL_REVOKED"].includes(result.error.code ?? "");
      return { kind: "denied", credentialReview } as const;
    }
    return {
      kind:
        result.error.status === 401
          ? "unauthenticated"
          : "unavailable",
    } as const;
  }
  const status = normalizeFirstSite(result.data);
  return status
    ? ({ kind: "loaded", status } as const)
    : ({ kind: "unavailable" } as const);
}

export type FirstSiteActionResult =
  "completed" | "invalid" | "denied" | "blocked" | "uncertain";
export async function submitFirstSite(
  name: unknown,
  timezone: unknown,
  send: typeof requestGymtrackApi = requestGymtrackApi,
): Promise<FirstSiteActionResult> {
  if (
    typeof name !== "string" ||
    !name.trim() ||
    name.length > 150 ||
    typeof timezone !== "string" ||
    timezone.length > 50
  )
    return "invalid";
  try {
    const result = normalizeFirstSite(
      await send(FIRST_SITE_PATH, {
        method: "POST",
        body: { name, ...(timezone ? { timezone } : {}) },
      }),
    );
    return result?.state === "completed" ? "completed" : "uncertain";
  } catch (error) {
    if (error instanceof GymtrackApiError) {
      if (error.status === 400) return "invalid";
      if (error.status === 401 || error.status === 403) return "denied";
      if (error.status === 409) return "blocked";
    }
    return "uncertain";
  }
}
