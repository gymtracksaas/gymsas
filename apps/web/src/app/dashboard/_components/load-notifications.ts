"use server";

import { announcement } from "../announcements/contracts";
import { cookies } from "next/headers";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";

function refreshDelay(value: object) {
  if (!("refreshAfterMs" in value)) return null;
  if (typeof value.refreshAfterMs !== "number" || !Number.isSafeInteger(value.refreshAfterMs) || value.refreshAfterMs <= 0) {
    throw new Error("Invalid announcement expiry");
  }
  return value.refreshAfterMs;
}

function parseSummary(value: unknown) {
  if (!value || typeof value !== "object" || !("total" in value) || typeof value.total !== "number"
    || !Number.isSafeInteger(value.total) || value.total < 0 || !("importantAnnouncement" in value)) {
    throw new Error("Invalid announcement summary");
  }
  const important = value.importantAnnouncement === null ? null : announcement(value.importantAnnouncement);
  if (important && (important.priority !== "important" || !value.total)) throw new Error("Invalid announcement priority");
  return { total: value.total, important, refreshAfterMs: refreshDelay(value) };
}

function parseFeed(value: unknown) {
  if (!value || typeof value !== "object" || !("total" in value) || typeof value.total !== "number"
    || !Number.isSafeInteger(value.total) || value.total < 0 || !("items" in value)
    || !Array.isArray(value.items) || value.items.length !== Math.min(20, value.total)) {
    throw new Error("Invalid announcement feed");
  }
  const items = value.items.map(announcement);
  return { ...parseSummary(value), items };
}

export async function loadNotificationCount(organizationId: string, revision: string | null) {
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return undefined;
  const result = await createCustomerApiRequester().lookup({
    path: "/announcements/count", organizationId, validateResponse: parseSummary,
  });
  if (result.ok) return result.data;
  return result.failure === "unauthenticated" || result.failure === "forbidden"
    || result.failure === "organization-inactive" ? undefined : null;
}

export async function loadNotifications(organizationId: string, revision: string | null) {
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return undefined;
  const result = await createCustomerApiRequester().lookup({
    path: "/announcements", organizationId, validateResponse: parseFeed,
  });
  if (result.ok) return result.data;
  return result.failure === "unauthenticated" || result.failure === "forbidden"
    || result.failure === "organization-inactive" ? undefined : null;
}
