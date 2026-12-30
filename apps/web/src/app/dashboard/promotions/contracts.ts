import type { ResponseValidator } from "@/lib/api/customer-api";
import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import { formatMad, formatSiteDate } from "../../../lib/format.ts";
import { asRecord } from "../../../lib/record.ts";
import { priceFromMinor } from "../_lib/membership-payment.ts";
import { parsePlanPrice, planPriceMessage } from "../plans/contracts.ts";

export const PROMOTIONS_PATH = "/dashboard/promotions";
export const OFFER_PAGE_SIZE = 25;
export const MAX_OFFER_OFFSET = 100000;
export const OFFER_NAME_LIMIT = 100;
const OFFER_PLAN_LIMIT = 50;

export const audienceLabels = {
  new: "Nouveaux membres",
  renewal: "Renouvellements",
  all: "Nouveaux membres et renouvellements",
} as const;
export const reductionLabels = {
  percent: "Pourcentage",
  amount: "Montant en moins",
  price: "Prix spécial",
} as const;
type OfferAudience = keyof typeof audienceLabels;
type OfferReduction = keyof typeof reductionLabels;
export type OfferState = "planned" | "active" | "ended";
export type OfferChange = "start" | "stop" | "delete";

export interface OfferPlan {
  id: string;
  name: string;
  isActive: boolean;
  priceMinor: string;
}

export interface Offer {
  id: string;
  name: string;
  audience: OfferAudience;
  reduction: OfferReduction;
  amountMinor: string | null;
  percentOff: number | null;
  startsOn: string | null;
  endsOn: string | null;
  state: OfferState;
  uses: number;
  collectedMinor: string;
  plans: (OfferPlan & { offerPriceMinor: string | null })[];
}

interface OfferPage {
  items: Offer[];
  hasMore: boolean;
}

export interface OfferDraft {
  name: string;
  audience: OfferAudience;
  reduction: OfferReduction;
  value: string;
  startsOn: string;
  endsOn: string;
  planIds: string[];
}

export interface OfferTerms {
  name: string;
  audience: OfferAudience;
  reduction: OfferReduction;
  amount: string | null;
  percentOff: number | null;
  startsOn: string | null;
  endsOn: string | null;
  planIds: string[];
}

export type OfferField = "name" | "value" | "planIds" | "startsOn" | "endsOn";
export type OfferOutcome = { ok: true } | { ok: false; message: string; refresh: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MINOR = /^(?:0|[1-9][0-9]{0,18})$/;
const states: readonly OfferState[] = ["planned", "active", "ended"];
export const offerChanges: readonly OfferChange[] = ["start", "stop", "delete"];

export const isOfferId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
export const isAudience = (value: unknown): value is OfferAudience => typeof value === "string" && Object.hasOwn(audienceLabels, value);
export const isReduction = (value: unknown): value is OfferReduction => typeof value === "string" && Object.hasOwn(reductionLabels, value);
const isMinor = (value: unknown): value is string => typeof value === "string" && MINOR.test(value);
const isCount = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const isOptionalDate = (value: unknown): value is string | null => value === null || validCalendarDate(value);
const isPercent = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= 99;

function parsePlan(value: unknown): Offer["plans"][number] {
  const row = asRecord(value);
  if (!row) throw new Error("Invalid offer plan");
  const { id, name, isActive, priceMinor, offerPriceMinor } = row;
  if (!isOfferId(id) || typeof name !== "string" || typeof isActive !== "boolean" || !isMinor(priceMinor) ||
    !(offerPriceMinor === null || isMinor(offerPriceMinor))) {
    throw new Error("Invalid offer plan");
  }
  return { id, name, isActive, priceMinor, offerPriceMinor };
}

function parseOffer(value: unknown): Offer {
  const row = asRecord(value);
  if (!row) throw new Error("Invalid offer");
  const { id, name, audience, reduction, amountMinor, percentOff, startsOn, endsOn, plans, uses, collectedMinor } = row;
  const state = states.find((known) => known === row.state);
  if (!state || !isOfferId(id) || typeof name !== "string" || !name || !isAudience(audience) || !isReduction(reduction) ||
    !isOptionalDate(startsOn) || !isOptionalDate(endsOn) || !Array.isArray(plans) ||
    !isCount(uses) || !isMinor(collectedMinor)) {
    throw new Error("Invalid offer");
  }
  const common = { id, name, audience, reduction, startsOn, endsOn, state, uses, collectedMinor, plans: plans.map(parsePlan) };
  if (reduction === "percent" && isPercent(percentOff) && amountMinor === null) return { ...common, percentOff, amountMinor };
  if (reduction !== "percent" && isMinor(amountMinor) && percentOff === null) return { ...common, amountMinor, percentOff };
  throw new Error("Invalid offer reduction");
}

export function offerPageResponse(offset: number): ResponseValidator<OfferPage> {
  return (value) => {
    const page = asRecord(value);
    if (!page || !Array.isArray(page.items) || page.items.length > OFFER_PAGE_SIZE || page.limit !== OFFER_PAGE_SIZE ||
      page.offset !== offset || typeof page.hasMore !== "boolean") {
      throw new Error("Invalid offer page");
    }
    return { items: page.items.map(parseOffer), hasMore: page.hasMore };
  };
}

type Reduction = Pick<OfferTerms, "reduction" | "amount" | "percentOff">;

export function readReduction({ reduction, value }: Pick<OfferDraft, "reduction" | "value">):
  { ok: true; terms: Reduction } | { ok: false; message: string } {
  if (reduction === "percent") {
    const typed = /^([1-9][0-9]?)\s*%?$/.exec(value.trim());
    return typed
      ? { ok: true, terms: { reduction, amount: null, percentOff: Number(typed[1]) } }
      : { ok: false, message: "Écrivez un pourcentage entier entre 1 et 99." };
  }
  const parsed = parsePlanPrice(value);
  if (!parsed.ok) return { ok: false, message: planPriceMessage(parsed.reason) };
  if (parsed.price === "0.00") return { ok: false, message: "Écrivez un montant au-dessus de 0 MAD." };
  return { ok: true, terms: { reduction, amount: parsed.price, percentOff: null } };
}

export function reducedPriceMinor(priceMinor: string, { reduction, amount, percentOff }: Reduction): string | null {
  const normal = BigInt(priceMinor);
  const given = BigInt(amount?.replace(".", "") ?? 0);
  const reduced = reduction === "percent"
    ? normal * BigInt(100 - (percentOff ?? 0)) / BigInt(100)
    : reduction === "price" ? given : normal - given;
  return reduced > BigInt(0) && reduced < normal ? reduced.toString() : null;
}

export function checkOffer(draft: OfferDraft, plans: readonly OfferPlan[], today: string):
  { ok: true; terms: OfferTerms } | { ok: false; field: OfferField; message: string } {
  const refused = (field: OfferField, message: string) => ({ ok: false as const, field, message });
  const name = draft.name.trim();
  if (!name) return refused("name", "Donnez un nom à l’offre.");
  if (name.length > OFFER_NAME_LIMIT) return refused("name", `Utilisez ${OFFER_NAME_LIMIT} caractères au maximum.`);
  const reduction = readReduction(draft);
  if (!reduction.ok) return refused("value", reduction.message);
  const chosen = plans.filter(({ id }) => draft.planIds.includes(id));
  if (!chosen.length) return refused("planIds", "Choisissez au moins une formule.");
  if (chosen.length !== new Set(draft.planIds).size) {
    return refused("planIds", "Une formule choisie n’est plus disponible. Fermez cette fenêtre, puis recommencez.");
  }
  if (chosen.length > OFFER_PLAN_LIMIT) return refused("planIds", `Choisissez ${OFFER_PLAN_LIMIT} formules au maximum.`);
  const impossible = chosen.filter(({ priceMinor }) => reducedPriceMinor(priceMinor, reduction.terms) === null);
  if (impossible.length) {
    return refused("planIds", `Le nouveau prix doit être au-dessus de 0 MAD et plus bas que le prix normal. À corriger : ${impossible.map((plan) => plan.name).join(", ")}.`);
  }
  if (draft.startsOn && !validCalendarDate(draft.startsOn)) return refused("startsOn", "Choisissez une date valide.");
  if (draft.endsOn && !validCalendarDate(draft.endsOn)) return refused("endsOn", "Choisissez une date valide.");
  if (draft.endsOn && draft.endsOn < today) return refused("endsOn", "Le dernier jour ne peut pas être déjà passé.");
  if (draft.startsOn && draft.endsOn && draft.endsOn < draft.startsOn) {
    return refused("endsOn", "Le dernier jour doit être le même que le premier jour ou venir après.");
  }
  return {
    ok: true,
    terms: {
      name, audience: draft.audience, ...reduction.terms,
      startsOn: draft.startsOn || null, endsOn: draft.endsOn || null, planIds: chosen.map(({ id }) => id),
    },
  };
}

export const emptyDraft: OfferDraft = {
  name: "", audience: "all", reduction: "percent", value: "", startsOn: "", endsOn: "", planIds: [],
};

export function draftOf(offer: Offer): OfferDraft {
  return {
    name: offer.name, audience: offer.audience, reduction: offer.reduction,
    value: offer.amountMinor === null ? String(offer.percentOff) : priceFromMinor(offer.amountMinor),
    startsOn: offer.startsOn ?? "", endsOn: offer.endsOn ?? "", planIds: offer.plans.map(({ id }) => id),
  };
}

export function copyOf(offer: Offer, today: string): OfferDraft {
  const draft = draftOf(offer);
  const suffix = " (copie)";
  const upcoming = (date: string) => (date >= today ? date : "");
  return {
    ...draft,
    name: `${draft.name.slice(0, OFFER_NAME_LIMIT - suffix.length).trimEnd()}${suffix}`,
    startsOn: upcoming(draft.startsOn), endsOn: upcoming(draft.endsOn),
    planIds: offer.plans.filter(({ isActive }) => isActive).map(({ id }) => id),
  };
}

export function reductionText({ reduction, amountMinor, percentOff }: Offer): string {
  if (reduction === "percent") return `${percentOff} % de réduction`;
  const amount = formatMad(amountMinor ?? "");
  return reduction === "price" ? `Prix spécial : ${amount}` : `${amount} de réduction`;
}

export function resultText({ uses, collectedMinor }: Offer): string {
  if (uses === 0) return "Pas encore utilisée";
  return `Utilisée ${uses} fois · ${formatMad(collectedMinor)} encaissés`;
}

export function datesText({ startsOn, endsOn, state }: Offer): string {
  const from = startsOn && formatSiteDate(startsOn);
  const to = endsOn && formatSiteDate(endsOn);
  if (from && to) return `Du ${from} au ${to} inclus`;
  if (from) return `À partir du ${from}, ${state === "ended" ? "arrêtée par le propriétaire" : "jusqu’à ce que vous l’arrêtiez"}`;
  const ending = to ? `Jusqu’au ${to} inclus, ` : "";
  const start = state === "ended" ? "jamais démarrée" : "à démarrer par vous";
  return ending ? `${ending}${start}` : `${start.charAt(0).toUpperCase()}${start.slice(1)}`;
}
