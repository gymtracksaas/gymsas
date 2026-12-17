"use server";

import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { createCustomerApiRequester } from "@/lib/api/customer-api";

type Command = { kind: "publish"; priority: "normal" | "important"; title: string; body: string; siteIds: string[] | null; expiresAt: string | null; key: string } | { kind: "withdraw"; id: string };

export async function submitAnnouncement(organizationId: string, revision: string | null, command: Command) {
  if (((await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null) !== revision) return false;
  if (!command || (command.kind !== "publish" && command.kind !== "withdraw")) return false;
  if (command.kind === "withdraw" && (typeof command.id !== "string" || !/^[0-9a-f-]{36}$/i.test(command.id))) return false;
  if (command.kind === "publish" && (command.siteIds === undefined || command.expiresAt === undefined)) return false;
  const request = createCustomerApiRequester();
  const result = await request.mutate({
    method: "POST",
    organizationId,
    ...(command.kind === "publish" ? {
      path: "/announcements", idempotencyKey: command.key, body: {
        priority: command.priority, title: command.title, body: command.body, siteIds: command.siteIds, expiresAt: command.expiresAt,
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
