import { validTimestamp } from "../../../lib/api/timestamp.ts";

const LINK_PATTERN = /^\/dashboard(?:\/[\w-]+)*(?:\?[\w=&.%-]+)?$/;

export interface NotificationItem {
  readonly id: string;
  readonly message: string;
  readonly link: string;
  readonly createdAt: string;
  readonly read: boolean;
}

export interface NotificationItems {
  readonly items: readonly NotificationItem[];
  readonly hasMore: boolean;
  readonly asOf: string | null;
}

function notificationItem(value: unknown): NotificationItem {
  if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string"
    || !("message" in value) || typeof value.message !== "string" || !value.message.trim()
    || !("link" in value) || typeof value.link !== "string" || !LINK_PATTERN.test(value.link)
    || !("createdAt" in value) || typeof value.createdAt !== "string" || !validTimestamp(value.createdAt)
    || !("read" in value) || typeof value.read !== "boolean") throw new Error("Invalid notification");
  return { id: value.id, message: value.message, link: value.link, createdAt: value.createdAt, read: value.read };
}

export function notificationItems(value: unknown): NotificationItems {
  if (value === undefined) return { items: [], hasMore: false, asOf: null };
  if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items) || value.items.length > 20
    || !("hasMore" in value) || typeof value.hasMore !== "boolean"
    || !("asOf" in value) || typeof value.asOf !== "string" || !validTimestamp(value.asOf)) throw new Error("Invalid notifications");
  return { items: value.items.map(notificationItem), hasMore: value.hasMore, asOf: value.asOf };
}

export function notificationHref(link: string, organizationId: string): string {
  const [path = "/dashboard", query = ""] = link.split("?");
  const params = new URLSearchParams(query);
  params.set("organization", organizationId);
  return `${path}?${params}`;
}

type Dated<Announcement> =
  | { readonly kind: "announcement"; readonly at: string; readonly item: Announcement }
  | { readonly kind: "notification"; readonly at: string; readonly item: NotificationItem };

export function newestFirst<Announcement extends { readonly publishedAt: string }>(
  announcements: readonly Announcement[],
  notifications: readonly NotificationItem[],
): Dated<Announcement>[] {
  return [
    ...notifications.map((item) => ({ kind: "notification" as const, at: item.createdAt, item })),
    ...announcements.map((item) => ({ kind: "announcement" as const, at: item.publishedAt, item })),
  ].sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
}
