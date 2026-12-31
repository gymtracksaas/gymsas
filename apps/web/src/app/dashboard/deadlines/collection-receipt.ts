import { receiptSnapshotFields, type ReceiptSnapshot } from './receipt-number.ts';
import type { ReceiptSummary } from "./receipt.ts";
import { memberFullName } from "../members/contracts.ts";
import { createResponseReaders, UUID } from "./response-fields.ts";

export type ReceiptMembership = Pick<ReceiptSummary, "membershipId" | "plan" | "startDate" | "endDate"> & {
  member: Pick<ReceiptSummary["member"], "id" | "fullName" | "firstName" | "lastName">;
  siteId: string;
};

const { record, string, date } = createResponseReaders({
  record: () => new Error("Invalid receipt membership"),
  field: () => new Error("Invalid receipt membership field"),
  date: () => new Error("Invalid receipt membership date"),
});

function uuid(value: unknown): string {
  const text = string(value);
  if (!UUID.test(text)) throw new Error("Invalid receipt membership identifier");
  return text;
}

export function receiptMembership(value: unknown): ReceiptMembership {
  const row = record(value);
  const member = record(row.member);
  const plan = record(row.plan);
  if (typeof plan.durationMonths !== "number" || !Number.isSafeInteger(plan.durationMonths) || plan.durationMonths < 1) {
    throw new Error("Invalid receipt plan");
  }
  return {
    membershipId: uuid(row.membershipId),
    siteId: uuid(row.siteId),
    member: {
      id: uuid(member.id),
      fullName: typeof member.fullName === "string" && member.fullName.trim() ? member.fullName : memberFullName({ firstName: string(member.firstName), lastName: string(member.lastName) }),
      firstName: string(member.firstName),
      lastName: string(member.lastName),
    },
    plan: { id: uuid(plan.id), name: string(plan.name), durationMonths: plan.durationMonths },
    startDate: date(row.startDate),
    endDate: date(row.endDate),
  };
}

export function grantedReceiptMembership(value: unknown, membershipId: string): ReceiptMembership | null {
  const row = record(value);
  if (string(row.id).toLowerCase() !== membershipId.toLowerCase()) throw new Error("Wrong receipt membership");
  const relations = record(row.relations);
  if (record(relations.member).access !== "granted" || record(relations.plan).access !== "granted") return null;
  return receiptMembership({ ...row, membershipId: row.id, member: relations.member, plan: relations.plan });
}

function dayBefore(isoDate: string): string {
  return new Date(Date.parse(isoDate + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
}

export function collectionReceipt({ membership, target, payment, period }: {
  membership: ReceiptMembership;
  target: { phone: string | null; memberCode: string | null; memberNumber: string; site: string };
  payment: { id: string; amount: string; receiptNumber?: string; receiptSnapshot?: ReceiptSnapshot; receivedAt: string; receivedAtText?: string; priceChange?: ReceiptSummary["priceChange"]; fees?: ReceiptSummary["fees"]; site?: { id: string; name: string } };
  period: { from: string; until: string };
}): ReceiptSummary {
  const { siteId, member, ...agreement } = membership;
  const snapshot = payment.receiptSnapshot;
  const paidPeriod = { startDate: snapshot?.periodStart ?? period.from, endDate: snapshot?.periodEnd ?? dayBefore(period.until) };
  const startDate = agreement.startDate === period.from ? paidPeriod.startDate : agreement.startDate;
  const endDate = agreement.endDate === dayBefore(period.until) ? paidPeriod.endDate : agreement.endDate;
  return {
    ...agreement,
    ...receiptSnapshotFields(snapshot ?? { receiptNumber: payment.receiptNumber }),
    ...(snapshot?.planName ? { plan: { ...agreement.plan, name: snapshot.planName } } : {}),
    startDate,
    endDate,
    paymentId: payment.id,
    exempt: false,
    member: { ...member, ...(snapshot ? { fullName: snapshot.memberName, firstName: snapshot.memberFirstName ?? '', lastName: snapshot.memberLastName ?? '' } : {}), phone: target.phone, memberCode: snapshot?.memberCode ?? target.memberCode, memberNumber: target.memberNumber },
    site: { id: payment.site?.id ?? siteId, name: snapshot?.siteName ?? payment.site?.name ?? target.site },
    paidPeriod,
    nextPaymentDate: endDate,
    amountMinor: payment.amount,
    ...(payment.priceChange ? { priceChange: payment.priceChange } : {}),
    ...(payment.fees?.length ? { fees: payment.fees, membershipPaid: true } : {}),
    currency: "MAD",
    recordedAt: payment.receivedAt,
    ...(payment.receivedAtText ? { recordedAtText: payment.receivedAtText } : {}),
  };
}
