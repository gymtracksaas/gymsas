import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import type { MembershipChanged } from "./membership-creation.ts";
import { parseQuote, type Quote } from "./quote.ts";

export interface PlanOffer {
  id: string;
  name: string;
  endsOn: string | null;
  priceMinor: string;
  quote: Quote;
}

interface OfferSelection {
  offers: PlanOffer[];
  offer: PlanOffer | null;
  quote: Quote | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function parseOffer(value: unknown): PlanOffer {
  if (typeof value !== "object" || value === null) throw new Error("Invalid plan offer");
  const { id, name, endsOn, priceMinor, quote } = value as Record<string, unknown>;
  const checked = parseQuote(quote);
  if (typeof id !== "string" || !UUID.test(id) || typeof name !== "string" || !name.trim() ||
    !(endsOn === null || validCalendarDate(endsOn)) || typeof priceMinor !== "string" || checked.totalMinor !== priceMinor) {
    throw new Error("Invalid plan offer");
  }
  return { id, name, endsOn, priceMinor, quote: checked };
}

export function offersField(value: unknown): { offers?: PlanOffer[] } {
  if (value === undefined || value === null) return {};
  if (!Array.isArray(value)) throw new Error("Invalid plan offers");
  return { offers: value.map(parseOffer) };
}

export function postedOffer(data: FormData): string | null | undefined {
  const posted = data.get("offerId");
  if (posted === null || posted === "") return undefined;
  if (typeof posted !== "string" || !UUID.test(posted) || !data.get("quoteVersion") || data.has("finalPrice")) return null;
  return posted;
}

export function selectOffer(
  plan: { quote?: Quote; offers?: PlanOffer[] } | null | undefined,
  change: Pick<MembershipChanged, "quote" | "offerId" | "offers"> | null,
  picked: string | null | undefined,
): OfferSelection {
  const offers = (change ? change.offers : plan?.offers) ?? [];
  const proposed = change ? change.offerId ?? null : offers[0]?.id ?? null;
  const wanted = picked === undefined ? proposed : picked;
  const offer = offers.find(({ id }) => id === wanted) ?? null;
  if (offer) return { offers, offer, quote: offer.quote };
  return { offers, offer, quote: change ? (change.offerId ? undefined : change.quote) : plan?.quote };
}

export function onlyOffersChanged(
  change: Pick<MembershipChanged, "offers" | "planActive" | "planName" | "price">,
  plan: { name: string; price: string; offers?: PlanOffer[] } | null | undefined,
): boolean {
  return Boolean(plan) && change.planActive && change.price === plan?.price && change.planName === plan.name && !sameOffers(plan.offers, change.offers);
}

export function sameOffers(previous: readonly PlanOffer[] = [], next: readonly PlanOffer[] = []): boolean {
  return previous.length === next.length && previous.every(({ id, quote }, index) =>
    id === next[index]?.id && quote.version === next[index]?.quote.version);
}
