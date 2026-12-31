import { asRecord } from "../../../lib/record.ts";

export const FEE_PAGE_SIZE = 25;
export const FEE_PATH = "/dashboard/fees";
export const feeId = (value: unknown): value is string => typeof value === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);

export interface FeeTerms {
  name: string;
  priceMinor: string;
  required: boolean;
  repeatable: boolean;
  active: boolean;
}
export type Fee = FeeTerms & { id: string; organizationId: string };
export type FeesPage = { items: Fee[]; limit: number; offset: number; hasMore: boolean };

export function feeTerms(value: unknown): FeeTerms | null {
  const row = asRecord(value);
  if (!row || typeof row.name !== "string" || !row.name.trim() || row.name.trim().length > 100 ||
    typeof row.priceMinor !== "string" || !/^[1-9][0-9]{0,11}$/.test(row.priceMinor) ||
    typeof row.required !== "boolean" || typeof row.repeatable !== "boolean" || typeof row.active !== "boolean") return null;
  return { name: row.name.trim(), priceMinor: row.priceMinor, required: row.required, repeatable: row.repeatable, active: row.active };
}

export function parseFee(value: unknown, organizationId: string): Fee {
  const row = asRecord(value);
  const terms = feeTerms(value);
  if (!row || !terms || !feeId(row.id) || typeof row.organizationId !== "string" || row.organizationId.toLowerCase() !== organizationId.toLowerCase()) {
    throw new Error("Frais invalides");
  }
  return { id: row.id, organizationId: row.organizationId, ...terms };
}

export function feePageResponse(organizationId: string, offset: number) {
  return (value: unknown): FeesPage => {
    const row = asRecord(value);
    if (!row || !Array.isArray(row.items) || row.items.length > FEE_PAGE_SIZE ||
      row.limit !== FEE_PAGE_SIZE || row.offset !== offset || typeof row.hasMore !== "boolean") throw new Error("Liste de frais invalide");
    return { items: row.items.map(item => parseFee(item, organizationId)), limit: FEE_PAGE_SIZE, offset, hasMore: row.hasMore };
  };
}

export function decimalFeePrice(value: string): string | null {
  const text = value.trim().replace(",", ".");
  if (!/^(0|[1-9]\d{0,9})(\.\d{1,2})?$/.test(text)) return null;
  const [whole, cents = ""] = text.split(".");
  const priceMinor = (BigInt(whole) * BigInt(100) + BigInt(cents.padEnd(2, "0"))).toString();
  return /^[1-9][0-9]{0,11}$/.test(priceMinor) ? priceMinor : null;
}

export function feeSubmitLabel(saved: boolean | undefined, chosen: boolean): string {
  if (saved === undefined || saved === chosen) return "Enregistrer";
  return chosen ? "Réactiver le frais" : "Arrêter le frais";
}

export function feePriceText(minor: string): string {
  const digits = minor.padStart(3, "0");
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
