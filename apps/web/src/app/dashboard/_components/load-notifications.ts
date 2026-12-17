"use server";

import { announcement } from "../announcements/contracts";
import { cookies } from "next/headers";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";

function parseFeed(value: unknown) {
  if (!value || typeof value !== "object" || !("total" in value) || typeof value.total !== "number"
    || !Number.isSafeInteger(value.total) || value.total < 0 || !("items" in value)
    || !Array.isArray(value.items) || value.items.length !== Math.min(20, value.total)) {
    throw new Error("Invalid announcement feed");
  }
  const items = value.items.map(announcement);
  return { total: value.total, items };
}

function parseCount(value: unknown) {
  if (!value || typeof value !== "object" || !("total" in value) || typeof value.total !== "number"
    || !Number.isSafeInteger(value.total) || value.total < 0 || Object.keys(value).length !== 1) {
    throw new Error("Invalid announcement count");
  }
  return value.total;
}

export async function loadNotificationCount(organizationId: string, revision: string | null) {
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return null;
  const result = await requestCustomerApi({
    path: "/announcements/count", organizationId, validateResponse: parseCount,
  });
  return result.ok ? result.data : null;
}

export async function loadNotifications(organizationId: string, revision: string | null) {
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return null;
  const result = await requestCustomerApi({
    path: "/announcements", organizationId, validateResponse: parseFeed,
  });
  return result.ok ? result.data : null;
}
