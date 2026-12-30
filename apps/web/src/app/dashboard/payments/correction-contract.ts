import { validCalendarDate, validUtcTimestamp } from "../../../lib/api/timestamp.ts";
import { createResponseReaders, UUID } from "../deadlines/response-fields.ts";

export const CORRECTION_READ_PATH = "/dashboard/payments/correction-read";

export interface ListedCorrection {
  replacesPaymentId: string | null;
  replacedByPaymentId: string | null;
  cashDueMinor: string;
  cashReturnTracked: boolean;
}

const EFFECTS = ["membership_cancelled", "period_cancelled", "unpaid_again"] as const;
const BLOCKS = ["paid_again", "member_inactive", "has_amount", "dates_changed", "return_first"] as const;
const RETURN_STATES = ["not_recorded", "pending", "returned", "none"] as const;

export type CorrectionEffect = (typeof EFFECTS)[number];
export type ReplacementBlock = (typeof BLOCKS)[number];
export type CashSource = "drawer" | "other";

export interface CorrectionTerms {
  planId: string;
  planName: string;
  startDate: string;
  endDate: string;
  priceMinor: string;
}

interface CashReturn {
  status: (typeof RETURN_STATES)[number];
  heldMinor: string;
  dueMinor: string;
  returned: { amountMinor: string; returnedAt: string; source: CashSource; personName: string | null } | null;
}

export interface PaymentCorrection {
  payment: {
    id: string;
    amountMinor: string;
    reversal: { reason: string } | null;
    cashReturn: CashReturn | null;
    replacesPaymentId: string | null;
    replacedByPaymentId: string | null;
  };
  effect: CorrectionEffect | null;
  terms: CorrectionTerms | null;
  replacement: {
    terms: "same" | "new";
    blocked: ReplacementBlock | null;
    plans: { id: string; name: string; price: string; months: number }[];
  } | null;
  people: { staffMembershipId: string; name: string | null; role: "owner" | "manager" | null; self: boolean }[];
}

export type CorrectionReadOutcome =
  | { result: "ready"; correction: PaymentCorrection; timeZone: string }
  | { result: "denied" }
  | { result: "unavailable" };

const MINOR = /^(0|[1-9][0-9]{0,18})$/;
const PRICE = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;
const { record, string } = createResponseReaders({
  record: () => new Error("Invalid payment correction"),
  field: () => new Error("Invalid payment correction field"),
  date: () => new Error("Invalid payment correction date"),
});

function matching(value: unknown, pattern: RegExp): string {
  const text = string(value);
  if (!pattern.test(text)) throw new Error("Invalid payment correction field");
  return text;
}

function oneOf<const T extends string>(value: unknown, choices: readonly T[]): T {
  const choice = choices.find((known) => known === value);
  if (choice === undefined) throw new Error("Invalid payment correction choice");
  return choice;
}

function nullable<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === null ? null : read(value);
}

function list<T>(value: unknown, read: (value: unknown) => T): T[] {
  if (!Array.isArray(value)) throw new Error("Invalid payment correction list");
  return value.map(read);
}

function day(value: unknown): string {
  if (!validCalendarDate(value)) throw new Error("Invalid payment correction date");
  return value;
}

function flag(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Invalid payment correction flag");
  return value;
}

const uuid = (value: unknown) => matching(value, UUID);

export function parseListedCorrection(value: unknown): ListedCorrection | null {
  if (value === undefined || value === null) return null;
  const row = record(value);
  return {
    replacesPaymentId: nullable(row.replacesPaymentId, uuid),
    replacedByPaymentId: nullable(row.replacedByPaymentId, uuid),
    cashDueMinor: matching(row.cashDueMinor, MINOR),
    cashReturnTracked: flag(row.cashReturnTracked),
  };
}

export function cashStillDue(correction: ListedCorrection | null): string | null {
  if (!correction || correction.cashDueMinor === "0") return null;
  return correction.cashReturnTracked || correction.replacedByPaymentId !== null ? correction.cashDueMinor : null;
}

export function paymentReference(id: string): string {
  return id.slice(0, 8);
}

export function correctionLinkTexts(correction: ListedCorrection | null): string[] {
  if (!correction) return [];
  return [
    ...(correction.replacesPaymentId ? [`Remplace le reçu ${paymentReference(correction.replacesPaymentId)}`] : []),
    ...(correction.replacedByPaymentId ? [`Remplacé par le reçu ${paymentReference(correction.replacedByPaymentId)}`] : []),
  ];
}

function parseCashReturn(value: unknown): CashReturn {
  const row = record(value);
  return {
    status: oneOf(row.status, RETURN_STATES),
    heldMinor: matching(row.heldMinor, MINOR),
    dueMinor: matching(row.dueMinor, MINOR),
    returned: nullable(row.returned, (entry) => {
      const { amountMinor, returnedAt, source, personName } = record(entry);
      if (!validUtcTimestamp(returnedAt)) throw new Error("Invalid return time");
      return {
        amountMinor: matching(amountMinor, MINOR),
        returnedAt,
        source: oneOf(source, ["drawer", "other"]),
        personName: nullable(personName, string),
      };
    }),
  };
}

export function parsePaymentCorrection(value: unknown, paymentId: string): PaymentCorrection {
  const row = record(value);
  const payment = record(row.payment);
  const id = uuid(payment.id);
  if (id.toLowerCase() !== paymentId.toLowerCase()) throw new Error("Wrong payment correction");
  return {
    payment: {
      id,
      amountMinor: matching(payment.amountMinor, MINOR),
      reversal: nullable(payment.reversal, (reversal) => ({ reason: string(record(reversal).reason) })),
      cashReturn: nullable(payment.cashReturn, parseCashReturn),
      replacesPaymentId: nullable(payment.replacesPaymentId, uuid),
      replacedByPaymentId: nullable(payment.replacedByPaymentId, uuid),
    },
    effect: nullable(row.effect, (effect) => oneOf(effect, EFFECTS)),
    terms: nullable(row.terms, (terms) => {
      const { planId, planName, startDate, endDate, priceMinor } = record(terms);
      return { planId: uuid(planId), planName: string(planName), startDate: day(startDate), endDate: day(endDate),
        priceMinor: matching(priceMinor, MINOR) };
    }),
    replacement: nullable(row.replacement, (replacement) => {
      const { terms, blocked, plans } = record(replacement);
      return {
        terms: oneOf(terms, ["same", "new"]),
        blocked: nullable(blocked, (reason) => oneOf(reason, BLOCKS)),
        plans: list(plans, (entry) => {
          const plan = record(entry);
          const { months } = plan;
          if (typeof months !== "number" || !Number.isSafeInteger(months) || months < 1) throw new Error("Invalid plan duration");
          return { id: uuid(plan.id), name: string(plan.name), price: matching(plan.price, PRICE), months };
        }),
      };
    }),
    people: list(row.people, (entry) => {
      const person = record(entry);
      return {
        staffMembershipId: uuid(person.staffMembershipId),
        name: nullable(person.name, string),
        role: nullable(person.role, (role) => oneOf(role, ["owner", "manager"])),
        self: flag(person.self),
      };
    }),
  };
}

export function parseCorrectionReadOutcome(value: unknown, paymentId: string): CorrectionReadOutcome {
  const row = record(value);
  if (row.result === "denied" || row.result === "unavailable") return { result: row.result };
  if (row.result !== "ready") throw new Error("Invalid correction answer");
  return { result: "ready", correction: parsePaymentCorrection(row.correction, paymentId), timeZone: string(row.timeZone) };
}

export function parseCorrectionReadRequest(value: unknown): { organizationId: string; paymentId: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const { organizationId, paymentId } = value as Record<string, unknown>;
  return typeof organizationId === "string" && UUID.test(organizationId) && typeof paymentId === "string" && UUID.test(paymentId)
    ? { organizationId, paymentId }
    : null;
}

type CashMovement = { kind: "collect" | "return" | "none"; amountMinor: string };

export function cashMovement(totalMinor: string, heldMinor: string): CashMovement {
  const difference = BigInt(totalMinor) - BigInt(heldMinor);
  if (difference === BigInt(0)) return { kind: "none", amountMinor: "0" };
  return difference > BigInt(0)
    ? { kind: "collect", amountMinor: difference.toString() }
    : { kind: "return", amountMinor: (-difference).toString() };
}

export function minorFromPrice(price: string): string {
  return BigInt(price.replace(".", "")).toString();
}
