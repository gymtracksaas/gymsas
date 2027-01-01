"use server";

import { readCashShiftReminders } from "@/lib/api/cash-shift-reminders";
import { receivedAnnouncement } from "../announcements/contracts";
import { cookies } from "next/headers";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { validTimestamp } from "@/lib/api/timestamp";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { validUuid } from "../staff/contracts";
import { notificationItems, type NotificationItems } from "./notification-items";

function refreshDelay(value: object) {
  if (!("refreshAfterMs" in value)) return null;
  if (typeof value.refreshAfterMs !== "number" || !Number.isSafeInteger(value.refreshAfterMs) || value.refreshAfterMs <= 0) {
    throw new Error("Invalid announcement expiry");
  }
  return value.refreshAfterMs;
}

function unreadItems(value: object): number {
  if (!("unreadNotifications" in value)) return 0;
  if (typeof value.unreadNotifications !== "number" || !Number.isSafeInteger(value.unreadNotifications) || value.unreadNotifications < 0) {
    throw new Error("Invalid notification count");
  }
  return value.unreadNotifications;
}

function parseSummary(value: unknown) {
  if (!value || typeof value !== "object" || !("total" in value) || typeof value.total !== "number"
    || !Number.isSafeInteger(value.total) || value.total < 0 || !("unread" in value) || typeof value.unread !== "number"
    || !Number.isSafeInteger(value.unread) || value.unread < 0 || value.unread > value.total || !("importantAnnouncement" in value)) {
    throw new Error("Invalid announcement summary");
  }
  const important = value.importantAnnouncement === null ? null : receivedAnnouncement(value.importantAnnouncement);
  if (important && (important.priority !== "important" || !value.total)) throw new Error("Invalid announcement priority");
  return {
    total: value.total, unread: value.unread, unreadNotifications: unreadItems(value), important,
    refreshAfterMs: refreshDelay(value),
    ...("cashShiftReminders" in value?{cashShiftReminders:readCashShiftReminders(value.cashShiftReminders)}:{}),
  };
}

function parseFeed(value: unknown) {
  if (!value || typeof value !== "object" || !("total" in value) || typeof value.total !== "number"
    || !Number.isSafeInteger(value.total) || value.total < 0 || !("items" in value)
    || !Array.isArray(value.items) || value.items.length !== Math.min(20, value.total)) {
    throw new Error("Invalid announcement feed");
  }
  const items = value.items.map(receivedAnnouncement);
  const notifications: NotificationItems = notificationItems("notifications" in value ? value.notifications : undefined);
  return { ...parseSummary(value), items, notifications };
}

export async function loadNotificationCount(organizationId: string, revision: string | null) {
  if (!await sameSession(revision)) return undefined;
  const result = await createCustomerApiRequester().lookup({
    path: "/announcements/count", organizationId, validateResponse: parseSummary,
  });
  if (result.ok) return result.data;
  return result.failure === "unauthenticated" || result.failure === "forbidden"
    || result.failure === "organization-inactive" ? undefined : null;
}

export async function loadNotifications(organizationId: string, revision: string | null) {
  if (!await sameSession(revision)) return undefined;
  const result = await createCustomerApiRequester().lookup({
    path: "/announcements", organizationId, validateResponse: parseFeed,
  });
  if (result.ok) return result.data;
  return result.failure === "unauthenticated" || result.failure === "forbidden"
    || result.failure === "organization-inactive" ? undefined : null;
}

async function sameSession(revision: string | null) {
  return ((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) === revision;
}

async function markOpened(collection: "announcements" | "notifications", organizationId: string, revision: string | null, id: string) {
  if (typeof id !== "string" || !validUuid(id) || !await sameSession(revision)) return false;
  const result = await createCustomerApiRequester().mutate({
    method: "POST", path: `/${collection}/${id}/read`, organizationId, body: { read: true },
    validateResponse(value) {
      if (!value || typeof value !== "object" || !("id" in value) || value.id !== id) throw new Error("Invalid reading");
      return true;
    },
  });
  return result.ok;
}

export async function markAnnouncementRead(organizationId: string, revision: string | null, announcementId: string) {
  return markOpened("announcements", organizationId, revision, announcementId);
}

export async function markNotificationRead(organizationId: string, revision: string | null, notificationId: string) {
  return markOpened("notifications", organizationId, revision, notificationId);
}

export async function markAllNotificationsRead(organizationId: string, revision: string | null, until: string) {
  if (typeof until !== "string" || !validTimestamp(until) || !await sameSession(revision)) return false;
  const result = await createCustomerApiRequester().mutate({
    method: "POST", path: "/notifications/read-all", organizationId, body: { until },
    validateResponse(value) {
      if (!value || typeof value !== "object" || !("until" in value) || value.until !== until) throw new Error("Invalid reading");
      return true;
    },
  });
  return result.ok;
}
