export const pageSize = 20;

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
      || !("siteIds" in item) || (item.siteIds !== null && (!Array.isArray(item.siteIds) || !item.siteIds.length
        || !item.siteIds.every((id: unknown): id is string => typeof id === "string")))) {
      throw new Error("Invalid announcement audience or expiry");
    }
    return { ...announcement(item), withdrawnAt: item.withdrawnAt, expired: item.expired,
      expiresAt: item.expiresAt, siteIds: item.siteIds };
  });
  return { items, hasMore: value.hasMore };
}
