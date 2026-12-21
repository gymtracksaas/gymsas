"use server";

import { MOROCCO_TIME_ZONE } from "@/lib/format";
import { dateFormat } from "./contracts";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { createCustomerApiRequester } from "@/lib/api/customer-api";

const localTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: MOROCCO_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export async function previewExpiration(value: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const wallTime = Date.parse(value + ":00Z");
  if (!Number.isFinite(wallTime)) return null;
  const matches = [0, 1].map(hours => new Date(wallTime - hours * 3600000))
    .filter(date => localTime.format(date).replace(" ", "T") === value);
  const [instant] = matches;
  if (matches.length !== 1 || !instant || instant.getTime() <= Date.now()) return null;
  return { iso: instant.toISOString(), label: dateFormat.format(instant) };
}

type Command = { kind: "publish"; priority: "normal" | "important"; title: string; body: string; siteIds: string[] | null; roleIds: string[] | null; expiresAt: string | null; key: string } | { kind: "withdraw"; id: string };

export async function submitAnnouncement(organizationId: string, revision: string | null, command: Command) {
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return false;
  if (!command || (command.kind !== "publish" && command.kind !== "withdraw")) return false;
  if (command.kind === "withdraw" && (typeof command.id !== "string" || !/^[0-9a-f-]{36}$/i.test(command.id))) return false;
  if (command.kind === "publish" && (command.siteIds === undefined || command.roleIds === undefined || command.expiresAt === undefined)) return false;
  const request = createCustomerApiRequester();
  const result = await request.mutate({
    method: "POST",
    organizationId,
    ...(command.kind === "publish" ? {
      path: "/announcements", idempotencyKey: command.key, body: {
        priority: command.priority, title: command.title, body: command.body, siteIds: command.siteIds, roleIds: command.roleIds, expiresAt: command.expiresAt,
      },
    } : {
      path: `/announcements/${command.id}/withdraw`, body: { confirm: true },
    }),
    validateResponse(value) {
      if (!value || typeof value !== "object" || !("id" in value) || typeof value.id !== "string"
        || (command.kind === "withdraw" && value.id !== command.id)) throw new Error("Invalid announcement response");
      return value.id;
    },
  });
  return result.ok;
}
