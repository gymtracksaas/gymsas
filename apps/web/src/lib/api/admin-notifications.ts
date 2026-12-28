import {
  contractArray, contractCount, contractFail, contractObject, contractText, contractTimestamp, requestAdminApi,
  type AdminRequestDependencies,
} from "./admin-client.ts";

const ADMIN_NOTIFICATIONS_PATH = "/v1/admin/notifications";
const ADMIN_LINK = /^\/admin(?:\/[\w-]+)*(?:\?[\w=&.%-]+)?$/;

export interface AdminNotification {
  readonly id: string;
  readonly message: string;
  readonly link: string;
  readonly createdAt: string;
  readonly read: boolean;
}

export interface AdminNotificationPage {
  readonly unread: number;
  readonly hasMore: boolean;
  readonly asOf: string;
  readonly items: readonly AdminNotification[];
}

function flag(record: Record<string, unknown>, key: string, context: string): boolean {
  const value = record[key];
  if (typeof value !== "boolean") contractFail(`${context} has a non-boolean "${key}".`);
  return value;
}

export function normalizeAdminNotifications(value: unknown): AdminNotificationPage {
  const page = contractObject(value, "Notifications");
  return {
    unread: contractCount(page.unread, "unread", "Notifications"),
    hasMore: flag(page, "hasMore", "Notifications"),
    asOf: contractTimestamp(page, "asOf", "Notifications"),
    items: contractArray(page.items, "Notification list").map((entry) => {
      const item = contractObject(entry, "Notification");
      const link = contractText(item, "link", "Notification");
      if (!ADMIN_LINK.test(link)) contractFail("Notification has an unusable link.");
      return {
        id: contractText(item, "id", "Notification"),
        message: contractText(item, "message", "Notification"),
        link,
        createdAt: contractTimestamp(item, "createdAt", "Notification"),
        read: flag(item, "read", "Notification"),
      };
    }),
  };
}

export async function listAdminNotifications(dependencies: AdminRequestDependencies = {}): Promise<AdminNotificationPage> {
  return normalizeAdminNotifications(await requestAdminApi<unknown>(ADMIN_NOTIFICATIONS_PATH, dependencies));
}

export async function markAdminNotificationRead(id: string, dependencies: AdminRequestDependencies = {}): Promise<void> {
  await requestAdminApi<unknown>(`${ADMIN_NOTIFICATIONS_PATH}/${encodeURIComponent(id)}/read`, { ...dependencies, method: "POST" });
}

export async function markAllAdminNotificationsRead(until: string, dependencies: AdminRequestDependencies = {}): Promise<void> {
  await requestAdminApi<unknown>(`${ADMIN_NOTIFICATIONS_PATH}/read-all`, { ...dependencies, method: "POST", body: { until } });
}
