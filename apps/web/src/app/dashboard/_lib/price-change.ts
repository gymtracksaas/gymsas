import { formatPrice } from "../../../lib/format.ts";
import { priceFromMinor, type PaymentChoice } from "./membership-payment.ts";

export interface PriceChange {
  price: string;
  reason: string;
}

export interface PaidPrices {
  originalMinor: string;
  finalMinor: string;
  offerName?: string;
}

export interface PriceDraft {
  price: string;
  reason: string;
}

interface PriceDecision {
  ready: boolean;
  problem: string | null;
  change?: PriceChange;
  paid?: PaidPrices;
}

export const PRICE_REASON_LIMIT = 500;
export const PRICE_FORBIDDEN_MESSAGE =
  "Votre rôle ne permet pas cet encaissement avec un prix modifié. Demandez au propriétaire de la salle de vérifier vos droits.";

const PRICE = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;
const TYPED = /^([0-9]{1,10})(?:[.,]([0-9]{1,2}))?$/;
const MINOR = /^[1-9][0-9]{0,18}$/;

function minorOf(price: string): string {
  return BigInt(price.replace(".", "")).toString();
}

function typedPrice(text: string): string | null {
  const parts = TYPED.exec(text.replace(/\s/g, ""));
  return parts ? `${BigInt(parts[1] ?? "")}.${(parts[2] ?? "").padEnd(2, "0")}` : null;
}

export function priceDecision(draft: PriceDraft | null, normalPrice: string): PriceDecision {
  if (!draft) return { ready: true, problem: null };
  if (!draft.price.trim() || !PRICE.test(normalPrice)) return { ready: false, problem: null };
  const price = typedPrice(draft.price);
  if (!price) return { ready: false, problem: "Écrivez un montant en dirhams, par exemple 250 ou 250,50." };
  if (price === "0.00") return { ready: false, problem: "Le prix final doit être au-dessus de 0 MAD." };
  if (price === normalPrice) return { ready: false, problem: `${formatPrice(price)} est déjà le prix normal.` };
  const paid = { originalMinor: minorOf(normalPrice), finalMinor: minorOf(price) };
  const reason = draft.reason.trim();
  if (!reason || reason.length > PRICE_REASON_LIMIT) return { ready: false, problem: null, paid };
  return { ready: true, problem: null, paid, change: { price, reason } };
}

export function finalPrice({ paid }: PriceDecision, normalPrice: string): string {
  return paid ? priceFromMinor(paid.finalMinor) : normalPrice;
}

export function priceDifference({ originalMinor, finalMinor }: PaidPrices): { lowered: boolean; amountMinor: string } {
  const difference = BigInt(finalMinor) - BigInt(originalMinor);
  const lowered = difference < BigInt(0);
  return { lowered, amountMinor: (lowered ? -difference : difference).toString() };
}

export function postedPriceChange(data: FormData, payment: PaymentChoice | null): PriceChange | null | undefined {
  const posted = data.get("finalPrice");
  const reason = data.get("priceReason");
  if (posted === null && reason === null) return undefined;
  if (typeof posted !== "string" || typeof reason !== "string" || payment !== "cash") return null;
  const price = typedPrice(posted);
  const written = reason.replaceAll("\r\n", "\n").trim();
  return price && written && written.length <= PRICE_REASON_LIMIT ? { price, reason: written } : null;
}

export function paidPricesField(value: unknown, amountMinor: string, offer?: unknown): { priceChange?: PaidPrices } {
  if (offer !== undefined && offer !== null) {
    const { name, originalMinor } = typeof offer === "object" ? offer as Record<string, unknown> : {};
    if (typeof name !== "string" || !name.trim()) throw new Error("Invalid applied offer");
    return paidPricesField({ originalMinor, finalMinor: amountMinor, offerName: name }, amountMinor);
  }
  if (value === undefined || value === null) return {};
  if (typeof value !== "object") throw new Error("Invalid changed price");
  const { originalMinor, finalMinor, offerName } = value as Record<string, unknown>;
  if (typeof originalMinor !== "string" || !MINOR.test(originalMinor) || finalMinor !== amountMinor ||
    !MINOR.test(amountMinor) || originalMinor === amountMinor) throw new Error("Invalid changed price");
  return { priceChange: { originalMinor, finalMinor: amountMinor, ...(typeof offerName === "string" ? { offerName } : {}) } };
}

export function priceChangeRefusal(refusal: { failure?: string; code?: string }, sent: boolean): string | null {
  if (refusal.code === "PRICE_CHANGE_INVALID") return "Le prix final doit être au-dessus de 0 MAD et différent du prix normal.";
  if (refusal.code === "PRICE_CHANGE_REASON_REQUIRED") return "Écrivez le motif du changement de prix.";
  return sent && refusal.failure === "forbidden" ? PRICE_FORBIDDEN_MESSAGE : null;
}
