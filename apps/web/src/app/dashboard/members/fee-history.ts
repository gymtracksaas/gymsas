export type FeeHistory = { items: Array<{ id: string; name: string; quantity: number; unitMinor: string; amountMinor: string; recordedAt: string; cancelled: boolean }>; nextAfterId: string | null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export function parseFeeHistory(value: unknown): FeeHistory {
  if (typeof value !== "object" || value === null) throw Error("Invalid fee history");
  const row = value as Record<string,unknown>;
  if (!Array.isArray(row.items) || row.items.length > 20 || (row.nextAfterId !== null && (typeof row.nextAfterId !== "string" || !UUID.test(row.nextAfterId)))) throw Error("Invalid fee history page");
  const items = row.items.map(item => {
    if (typeof item !== "object" || item === null) throw Error("Invalid fee history item");
    const { id, name, quantity, unitMinor, amountMinor, recordedAt, cancelled } = item as Record<string,unknown>;
    if (typeof id !== "string" || !UUID.test(id) || typeof name !== "string" || !name.trim() ||
      typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 1 || quantity > 999 ||
      typeof unitMinor !== "string" || !/^[1-9][0-9]{0,11}$/.test(unitMinor) || typeof amountMinor !== "string" ||
      !/^\d+$/.test(amountMinor) || BigInt(unitMinor)*BigInt(quantity) !== BigInt(amountMinor) ||
      typeof recordedAt !== "string" || !Number.isFinite(Date.parse(recordedAt)) || typeof cancelled !== "boolean") throw Error("Invalid fee history item");
    return { id, name, quantity, unitMinor, amountMinor, recordedAt, cancelled };
  });
  return { items, nextAfterId: row.nextAfterId };
}
