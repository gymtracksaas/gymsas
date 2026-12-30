import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { date, enumValue, nullable, price, trimmedText, uuid, wholeNumber } from '../customer-domain/validation/scalars.js';
import { offerAudiences, offerReductions } from '../database/schema/offers.schema.js';
import { minorUnits, priceAfterPercentOff } from '../payments/quote.js';

const MAX_OFFER_PLANS = 50;
const inputFields = ['name', 'audience', 'reduction', 'amount', 'percentOff', 'startsOn', 'endsOn', 'planIds'] as const;

type OfferReduction = {
  reduction: (typeof offerReductions)[number];
  amountMinor: bigint | null;
  percentOff: number | null;
};

export type OfferInput = OfferReduction & {
  name: string;
  audience: (typeof offerAudiences)[number];
  startsOn: string | null;
  endsOn: string | null;
  planIds: string[];
};

function planIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_OFFER_PLANS) invalidRequest();
  const ids = value.map((entry: unknown) => uuid(entry));
  if (new Set(ids).size !== ids.length) invalidRequest();
  return ids;
}

function offerReduction(body: Record<string, unknown>): OfferReduction {
  const reduction = enumValue(offerReductions)(body.reduction);
  if (reduction === 'percent') {
    if (body.amount !== null) invalidRequest();
    return { reduction, amountMinor: null, percentOff: wholeNumber(1, 99)(body.percentOff) };
  }
  if (body.percentOff !== null) invalidRequest();
  const amountMinor = minorUnits(price(body.amount));
  if (amountMinor === 0n) invalidRequest();
  return { reduction, amountMinor, percentOff: null };
}

export function offerInput(value: unknown): OfferInput {
  const body = bodyRecord(value, inputFields);
  required(body, inputFields);
  const startsOn = nullable(date)(body.startsOn);
  const endsOn = nullable(date)(body.endsOn);
  if (startsOn !== null && endsOn !== null && endsOn < startsOn) invalidRequest();
  return {
    name: trimmedText(body.name, 100),
    audience: enumValue(offerAudiences)(body.audience),
    ...offerReduction(body),
    startsOn,
    endsOn,
    planIds: planIds(body.planIds),
  };
}

export function offerStateInput(value: unknown): 'active' | 'ended' {
  const body = bodyRecord(value, ['state']);
  return enumValue(['active', 'ended'])(body.state);
}

function reducedPrice(priceMinor: bigint, { reduction, amountMinor, percentOff }: OfferReduction): bigint {
  if (reduction === 'percent') return priceAfterPercentOff(priceMinor, percentOff ?? 0);
  return reduction === 'price' ? amountMinor ?? 0n : priceMinor - (amountMinor ?? 0n);
}

export function offerPrice(priceMinor: bigint, offer: OfferReduction): bigint | null {
  const result = reducedPrice(priceMinor, offer);
  return result > 0n && result < priceMinor ? result : null;
}
