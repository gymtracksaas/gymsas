import { date } from '../customer-domain/validation/scalars.js';
import type { InsuranceSettings } from '../gym-details/gym-details.validation.js';
import { addCalendarDays, conflict } from '../payments/calendar.js';
import { payloadHash } from '../payments/idempotency.js';
import type { Quote } from '../payments/quote.js';
import { insuranceWindow } from './insurance-window.js';

type Coverage = { startsOn: string; endsOn: string | null; cancelled: boolean };
type DueInsurance = {
  status: 'due';
  required: boolean;
  selected: boolean;
  kind: InsuranceSettings['kind'];
  priceMinor: string;
  startsOn: string;
  endsOn: string | null;
};
export type InsuranceCollection = { status: 'disabled' | 'covered' | 'unavailable' } | DueInsurance;

export const INSURANCE_RENEWAL_DAYS = 30;

export function insuranceCollection(settings: InsuranceSettings, input: {
  paidOn: string;
  membershipStartsOn: string | null;
  coverage: readonly Coverage[];
  selected: boolean;
}): InsuranceCollection {
  if (!settings.enabled) return { status: 'disabled' };
  const paidOn = date(input.paidOn);
  const target = input.membershipStartsOn === null ? paidOn : date(input.membershipStartsOn);
  const active = input.coverage.filter(period => !period.cancelled);
  const covering = active.find(period => period.startsOn <= target && (period.endsOn === null || period.endsOn >= target));
  if (covering) {
    const { endsOn } = covering;
    const renewable = input.membershipStartsOn === null && endsOn !== null
      && endsOn <= addCalendarDays(paidOn, INSURANCE_RENEWAL_DAYS) && !active.some(period => period.startsOn > endsOn);
    if (!renewable) return { status: 'covered' };
  }
  const previous = active.filter(period => period.startsOn <= target)
    .sort((left, right) => right.startsOn.localeCompare(left.startsOn))[0];
  if (settings.priceMinor === null || BigInt(settings.priceMinor) <= 0n) conflict();
  const window = insuranceWindow(settings.kind, {
    paidOn, membershipStartsOn: input.membershipStartsOn, latestEndsOn: previous?.endsOn,
  });
  if (active.some(period => (window.endsOn === null || period.startsOn <= window.endsOn)
    && (period.endsOn === null || period.endsOn >= window.startsOn))) return { status: 'unavailable' };
  return {
    status: 'due', required: settings.required, selected: settings.required || input.selected,
    kind: settings.kind, priceMinor: settings.priceMinor, ...window,
  };
}

export function insuranceCheckoutQuote(membership: Quote, insurance: InsuranceCollection, payment: 'cash' | 'later'): Quote {
  if (insurance.status !== 'due' || !insurance.selected) return membership;
  const lines: Quote['lines'] = [
    ...(payment === 'cash' ? membership.lines.filter(line => BigInt(line.amountMinor) !== 0n) : []),
    { kind: 'insurance', label: 'Assurance', quantity: 1, unitMinor: insurance.priceMinor, amountMinor: insurance.priceMinor },
  ];
  const totalMinor = lines.reduce((sum, line) => sum + BigInt(line.amountMinor), 0n).toString();
  const version = payloadHash({ membershipVersion: membership.version, insurance, payment, lines, totalMinor });
  return { version, lines, totalMinor };
}

export function insuranceConfirmation(membership: Quote, insurance: InsuranceCollection, payment: 'cash' | 'later', binding: { memberId: string | null; siteId: string; startsOn: string; endsOn: string }) {
  if (insurance.status !== 'due') return undefined;
  const build = (selection: DueInsurance) => {
    const quote = insuranceCheckoutQuote(membership, selection, payment);
    return { insurance: selection, quote, version: payloadHash({ quote, insurance: selection, payment, binding }) };
  };
  return {
    ...build(insurance),
    ...(insurance.required ? {} : { alternative: build({ ...insurance, selected: !insurance.selected }) }),
  };
}
