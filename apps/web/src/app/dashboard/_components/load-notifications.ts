"use server";

import { cookies } from "next/headers";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";

function parseFeed(value: unknown) {
  if (!value || typeof value !== "object" || !("total" in value) || typeof value.total !== "number"
    || !Number.isSafeInteger(value.total) || value.total < 0 || !("items" in value)
    || !Array.isArray(value.items) || value.items.length !== Math.min(20, value.total)) {
    throw new Error("Invalid announcement feed");
  }
  const items = value.items.map((item: unknown) => {
    if (!item || typeof item !== "object" || !("id" in item) || typeof item.id !== "string"
      || !("title" in item) || typeof item.title !== "string" || !item.title.trim()
      || !("body" in item) || typeof item.body !== "string" || !item.body.trim()
      || !("publishedAt" in item) || typeof item.publishedAt !== "string" || !Number.isFinite(Date.parse(item.publishedAt))) {
      throw new Error("Invalid announcement");
    }
    return { id: item.id, title: item.title, body: item.body, publishedAt: item.publishedAt };
  });
  return { total: value.total, items };
}

export async function loadNotifications(organizationId: string, revision: string | null) {
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return null;
  const result = await requestCustomerApi({
    path: "/announcements", organizationId, validateResponse: parseFeed,
  });
  return result.ok ? result.data : null;
}
