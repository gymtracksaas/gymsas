import { MOROCCO_TIME_ZONE } from "@/lib/format";

export const dateFormat = new Intl.DateTimeFormat("fr-MA", {
  dateStyle: "medium", timeStyle: "short", timeZone: MOROCCO_TIME_ZONE,
});

export const pageSize = 20;
export const peoplePageSize = 25;
export const maximumTargets = 100;

export type AudienceKind = "everyone" | "sites" | "roles" | "people";
export interface AudienceTarget { id: string; name: string | null; email: string | null }
export type Audience = { kind: "everyone" } | { kind: Exclude<AudienceKind, "everyone">; ids: string[] };

export const audienceNames: Record<AudienceKind, string> = {
  everyone: "Toute l’équipe", sites: "Sites", roles: "Rôles", people: "Personnes",
};

const missingTarget = { sites: "Site indisponible", roles: "Rôle supprimé", people: "Personne sans nom" };

export function targetLabel(kind: Exclude<AudienceKind, "everyone">, { name, email }: Omit<AudienceTarget, "id">) {
  const label = name?.trim();
  if (kind !== "people") return label || missingTarget[kind];
  const address = email?.trim();
  return label && address ? `${label} (${address})` : label || address || missingTarget.people;
}

const isNullableText = (value: unknown) => value === undefined || value === null || typeof value === "string";

function historyAudience(value: unknown): { kind: AudienceKind; targets: AudienceTarget[] } {
  if (!value || typeof value !== "object" || !("kind" in value) || typeof value.kind !== "string"
    || !Object.hasOwn(audienceNames, value.kind) || !("targets" in value) || !Array.isArray(value.targets)) {
    throw new Error("Invalid announcement audience");
  }
  const targets = value.targets.map((target: { id?: unknown; name?: unknown; email?: unknown } | null) => {
    if (!target || typeof target !== "object" || typeof target.id !== "string"
      || !isNullableText(target.name) || !isNullableText(target.email)) throw new Error("Invalid announcement audience");
    return { id: target.id, name: (target.name ?? null) as string | null, email: (target.email ?? null) as string | null };
  });
  return { kind: value.kind as AudienceKind, targets };
}

export function recipientCount(value: unknown) {
  if (!value || typeof value !== "object" || !("recipients" in value) || typeof value.recipients !== "number"
    || !Number.isSafeInteger(value.recipients) || value.recipients < 0) throw new Error("Invalid recipient count");
  return value.recipients;
}

export function announcement(item: unknown) {
  if (!item || typeof item !== "object" || !("id" in item) || typeof item.id !== "string"
    || !("priority" in item) || (item.priority !== "normal" && item.priority !== "important")
    || !("title" in item) || typeof item.title !== "string" || !item.title.trim()
    || !("body" in item) || typeof item.body !== "string" || !item.body.trim()
    || !("publishedAt" in item) || typeof item.publishedAt !== "string" || !Number.isFinite(Date.parse(item.publishedAt))) {
    throw new Error("Invalid announcement");
  }
  return { id: item.id, priority: item.priority, title: item.title, body: item.body, publishedAt: item.publishedAt };
}

export function historyPage(value: unknown, offset: number) {
  if (!value || typeof value !== "object" || !("offset" in value) || value.offset !== offset
    || !("limit" in value) || value.limit !== pageSize || !("hasMore" in value) || typeof value.hasMore !== "boolean"
    || !("items" in value) || !Array.isArray(value.items) || value.items.length > pageSize) {
    throw new Error("Invalid announcement history");
  }
  const items = value.items.map((item: unknown) => {
    if (!item || typeof item !== "object" || !("withdrawnAt" in item)
      || (item.withdrawnAt !== null && (typeof item.withdrawnAt !== "string" || !Number.isFinite(Date.parse(item.withdrawnAt))))) {
      throw new Error("Invalid withdrawal date");
    }
    if (!("expired" in item) || typeof item.expired !== "boolean" || !("expiresAt" in item)
      || (item.expiresAt !== null && (typeof item.expiresAt !== "string" || !Number.isFinite(Date.parse(item.expiresAt))))
      || !("audience" in item)) {
      throw new Error("Invalid announcement audience or expiry");
    }
    const message = announcement(item);
    return { ...message, withdrawnAt: item.withdrawnAt, expired: item.expired,
      publishedLabel: dateFormat.format(new Date(message.publishedAt)),
      withdrawnLabel: item.withdrawnAt && dateFormat.format(new Date(item.withdrawnAt)),
      expirationLabel: item.expiresAt && dateFormat.format(new Date(item.expiresAt)),
      expiresAt: item.expiresAt, audience: historyAudience(item.audience) };
  });
  return { items, hasMore: value.hasMore };
}
