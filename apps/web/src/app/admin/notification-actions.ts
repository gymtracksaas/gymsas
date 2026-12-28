"use server";

import { redirect } from "next/navigation";

import { isAdminSessionFailure } from "@/lib/api/admin";
import {
  listAdminNotifications, markAdminNotificationRead, markAllAdminNotificationsRead, type AdminNotificationPage,
} from "@/lib/api/admin-notifications";

async function attempt<T>(work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false }> {
  try {
    return { ok: true, value: await work() };
  } catch (error) {
    if (isAdminSessionFailure(error)) redirect("/login");
    return { ok: false };
  }
}

export async function loadAdminNotificationsAction(): Promise<AdminNotificationPage | null> {
  const result = await attempt(() => listAdminNotifications());
  return result.ok ? result.value : null;
}

export async function markAdminNotificationReadAction(id: string): Promise<boolean> {
  return (await attempt(() => markAdminNotificationRead(id))).ok;
}

export async function markAllAdminNotificationsReadAction(until: string): Promise<boolean> {
  return (await attempt(() => markAllAdminNotificationsRead(until))).ok;
}
