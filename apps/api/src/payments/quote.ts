import type { FeeConfirmation } from '../fees/fee-collection.js';
import { addCalendarDays } from './calendar.js';
import { payloadHash } from './idempotency.js';

type LineKind = 'membership' | 'discount' | 'supplement' | 'insurance' | 'fee';

type QuoteLine = {
  kind: LineKind;
  label: string | null;
  quantity: number;
  unitMinor: string;
  amountMinor: string;
};

export type Quote = { version: string; lines: QuoteLine[]; totalMinor: string };

type QuotedReduction = { name: string; priceMinor: string };

export type QuoteChanged = {
  quoteChanged: { siteId: string; startDate: string; endDate: string; quote: Quote; feeConfirmation?: FeeConfirmation };
};

type QuoteTerms = {
  memberId: string | null;
  siteId: string | null;
  planId: string | null;
  durationMonths: number | null;
  startDate: string | null;
  endDate: string | null;
};

export function minorUnits(price: string): bigint {
  return BigInt(price.replace('.', ''));
}

export function priceAfterPercentOff(priceMinor: bigint, percentOff: number): bigint {
  if (!Number.isInteger(percentOff) || percentOff < 0 || percentOff > 100 || priceMinor < 0n) {
    throw new RangeError('Invalid percentage');
  }
  return (priceMinor * BigInt(100 - percentOff)) / 100n;
}

export function calculateQuote(
  terms: QuoteTerms,
  items: readonly { kind: LineKind; label: string | null; quantity: number; unitMinor: bigint }[],
): Quote {
  const lines = items.map(({ kind, label, quantity, unitMinor }): QuoteLine => ({
    kind, label, quantity, unitMinor: unitMinor.toString(), amountMinor: (unitMinor * BigInt(quantity)).toString(),
  }));
  const totalMinor = lines.reduce((total, line) => total + BigInt(line.amountMinor), 0n).toString();
  const { memberId, siteId, planId, durationMonths, startDate, endDate } = terms;
  const version = payloadHash({ memberId, siteId, planId, durationMonths, startDate, endDate, lines, totalMinor });
  return { version, lines, totalMinor };
}

function membershipQuote(terms: QuoteTerms, planName: string | null, priceMinor: bigint, offer?: QuotedReduction): Quote {
  return calculateQuote(terms, [
    { kind: 'membership', label: planName, quantity: 1, unitMinor: priceMinor },
    ...(offer ? [{
      kind: 'discount' as const, label: offer.name, quantity: 1, unitMinor: BigInt(offer.priceMinor) - priceMinor,
    }] : []),
  ]);
}

export function planQuote(
  plan: { id: string; name: string; price: string; durationMonths: number },
  holder?: { memberId: string; siteId: string },
  offer?: QuotedReduction,
): Quote {
  return membershipQuote({
    memberId: holder?.memberId ?? null,
    siteId: holder?.siteId ?? null,
    planId: plan.id,
    durationMonths: plan.durationMonths,
    startDate: null,
    endDate: null,
  }, plan.name, minorUnits(plan.price), offer);
}

export function agreementQuote(
  agreement: {
    customerId: string; siteId: string; membershipPlanId: string; startDate: string; endDate: string; priceMinor: bigint;
  },
  planName: string | null,
): Quote {
  return membershipQuote({
    memberId: agreement.customerId,
    siteId: agreement.siteId,
    planId: agreement.membershipPlanId,
    durationMonths: null,
    startDate: agreement.startDate,
    endDate: agreement.endDate,
  }, planName, agreement.priceMinor);
}

export function periodQuote(
  period: {
    memberId: string; siteId: string; startsOn: string; endsOnExclusive: string; priceMinor: string;
    offer?: { name: string; originalMinor: string };
  },
  plan: { id: string; name: string | null } | null,
): Quote {
  return membershipQuote({
    memberId: period.memberId,
    siteId: period.siteId,
    planId: plan?.id ?? null,
    durationMonths: null,
    startDate: period.startsOn,
    endDate: addCalendarDays(period.endsOnExclusive, -1),
  }, plan?.name ?? null, BigInt(period.offer?.originalMinor ?? period.priceMinor),
  period.offer && { name: period.offer.name, priceMinor: period.priceMinor });
}

export function quoteDiffers(quote: Quote, confirmedVersion: string | undefined): boolean {
  return confirmedVersion !== undefined && confirmedVersion !== quote.version;
}

export function isQuoteChanged(answer: object): answer is QuoteChanged {
  return 'quoteChanged' in answer;
}
