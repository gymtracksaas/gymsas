import { feesTotal, parsePaidFees, type PaidFee } from '../_lib/fee-confirmation.ts';
import { formatMad, formatSiteDate, formatSiteDateTime, MOROCCO_TIME_ZONE } from "../../../lib/format.ts";
import { memberReference, parseMemberCode } from "../../../lib/member-code.ts";
import { memberFullName } from "../members/contracts.ts";
import { receiptSnapshotFields } from './receipt-number.ts';
import { insuranceEnglish, receiptSnapshotEnglish } from "../_components/member-message/english.ts";
import { receiptWords, type MessageLanguage } from "../_components/member-message/texts.ts";
import { paidPricesField, priceDifference, type PaidPrices } from "../_lib/price-change.ts";
import type { ResponseValidator } from "@/lib/api/customer-api";

import { createResponseReaders, DATE, UUID } from "./response-fields.ts";

export interface ReceiptSummary {
  membershipId: string;
  gymName?: string;
  receiptNumber?: string;
  collectorName?: string;
  namesCopiedOn?: string;
  paymentId: string | null;
  exempt: boolean;
  member: { id: string; fullName: string; firstName: string; lastName: string; phone: string | null; memberCode: string | null; memberNumber: string };
  site: { id: string; name: string };
  plan: { id: string; name: string; durationMonths: number };
  startDate: string;
  endDate: string;
  paidPeriod?: { startDate: string; endDate: string };
  nextPaymentDate: string;
  amountMinor: string;
  priceChange?: PaidPrices;
  fees?: PaidFee[];
  membershipPaid?: boolean;
  membershipFree?: boolean;
  insurance?: { priceMinor: string; kind: "once" | "yearly" | "calendar"; startsOn: string; endsOn: string | null; membershipPaid: boolean };
  currency: "MAD";
  recordedAt: string;
  recordedAtText?: string;
}

const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const MINOR = /^\d+$/;

const { record, string, date } = createResponseReaders({
  record: () => new Error("Invalid receipt"),
  field: () => new Error("Invalid receipt field"),
  date: () => new Error("Invalid receipt date"),
});

function uuid(value: unknown): string {
  const text = string(value);
  if (!UUID.test(text)) throw new Error("Invalid receipt identifier");
  return text;
}

export const parseReceiptSummary: ResponseValidator<ReceiptSummary> = (value) => {
  const row = record(value);
  const member = record(row.member);
  const site = record(row.site);
  const plan = record(row.plan);
  const paymentId = row.paymentId;
  const memberNumber = string(member.memberNumber);
  const amountMinor = string(row.amountMinor);
  if (!(paymentId === null || typeof paymentId === "string") ||
    typeof row.exempt !== "boolean" || !MINOR.test(amountMinor) ||
    row.currency !== "MAD" || !TIMESTAMP.test(string(row.recordedAt)) ||
    ((typeof member.phone !== "string") && member.phone !== null) ||
    !memberNumber.startsWith("GT-") || !MINOR.test(memberNumber.slice(3)) ||
    typeof plan.durationMonths !== "number" || !Number.isSafeInteger(plan.durationMonths) || plan.durationMonths < 1) {
    throw new Error("Invalid receipt summary");
  }
  const fees = row.fees === undefined ? undefined : parsePaidFees(row.fees);
  const feeMinor = feesTotal(fees);
  if (fees?.length && (!paymentId || row.exempt || typeof row.membershipPaid !== "boolean" || feeMinor > BigInt(amountMinor))) throw Error("Invalid paid fees");
  let insurance: ReceiptSummary["insurance"];
  if (row.insurance !== undefined) {
    const item = record(row.insurance);
    const { kind, priceMinor, membershipPaid } = item;
    if ((kind !== "once" && kind !== "yearly" && kind !== "calendar") || typeof priceMinor !== "string" ||
      !/^[1-9][0-9]{0,11}$/.test(priceMinor) || typeof membershipPaid !== "boolean" || row.exempt === true ||
      !paymentId || BigInt(priceMinor) > BigInt(amountMinor) || (!membershipPaid && BigInt(priceMinor) + feeMinor !== BigInt(amountMinor))) throw new Error("Invalid insurance receipt");
    const startsOn = date(item.startsOn);
    const endsOn = item.endsOn === null ? null : date(item.endsOn);
    if ((kind === "once") !== (endsOn === null) || (endsOn !== null && endsOn < startsOn)) throw new Error("Invalid insurance dates");
    insurance = { kind, priceMinor, startsOn, endsOn, membershipPaid };
  }
  if (fees?.length && row.membershipPaid === false && feeMinor + BigInt(insurance?.priceMinor ?? "0") !== BigInt(amountMinor)) throw Error("Invalid fee receipt total");
  const gymName = typeof row.gymName === "string" && row.gymName.trim() !== "" ? row.gymName.trim() : undefined;
  return {
    membershipId: uuid(row.membershipId),
    ...receiptSnapshotFields(row),
    ...(gymName ? { gymName } : {}),
    paymentId: paymentId === null ? null : uuid(paymentId),
    exempt: row.exempt,
    member: {
      id: uuid(member.id),
      fullName: typeof member.fullName === "string" && member.fullName.trim() ? member.fullName : memberFullName({ firstName: string(member.firstName), lastName: string(member.lastName) }),
      firstName: string(member.firstName),
      lastName: string(member.lastName),
      phone: member.phone,
      memberCode: parseMemberCode(member.memberCode),
      memberNumber,
    },
    site: { id: uuid(site.id), name: string(site.name) },
    plan: { id: uuid(plan.id), name: string(plan.name), durationMonths: plan.durationMonths },
    startDate: date(row.startDate),
    endDate: date(row.endDate),
    nextPaymentDate: date(row.nextPaymentDate),
    amountMinor,
    ...paidPricesField(row.priceChange, (BigInt(amountMinor) - BigInt(insurance?.priceMinor ?? "0") - feeMinor).toString(), row.offer),
    ...(fees?.length ? { fees, membershipPaid: row.membershipPaid === true } : {}),
    ...(insurance ? { insurance } : {}),
    currency: "MAD",
    recordedAt: string(row.recordedAt),
  };
};

export function dayAfter(isoDate: string): string {
  if (!DATE.test(isoDate)) return "";
  const next = new Date(isoDate + "T00:00:00.000Z");
  if (!Number.isFinite(next.getTime())) return "";
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

export function membershipWindow(start: string, months: number): { endDate: string; renewalFrom: string } {
  if (!DATE.test(start) || !Number.isSafeInteger(months) || months < 1) return { endDate: "", renewalFrom: "" };
  const source = new Date(start + "T00:00:00.000Z");
  const target = source.getUTCFullYear() * 12 + source.getUTCMonth() + months;
  const boundary = new Date(0);
  boundary.setUTCFullYear(Math.floor(target / 12), target % 12 + 1, 0);
  boundary.setUTCFullYear(Math.floor(target / 12), target % 12, Math.min(source.getUTCDate(), boundary.getUTCDate()));
  const anniversary = boundary.toISOString().slice(0, 10);
  const last = new Date(anniversary + "T00:00:00.000Z");
  last.setUTCDate(last.getUTCDate() - 1);
  const endDate = last.toISOString().slice(0, 10);
  return { endDate, renewalFrom: dayAfter(endDate) };
}

export function siteToday(timezone: string, instant: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit",
    }).formatToParts(instant);
    const part = (type: string) => parts.find((item) => item.type === type)?.value;
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return "";
  }
}

export type ReceiptOperation = "registration" | "renewal" | "late-payment";

export function receiptRenewalFrom(
  receipt: Pick<ReceiptSummary, "endDate" | "recordedAt" | "insurance" | "membershipPaid">,
  operation: ReceiptOperation,
  timeZone = MOROCCO_TIME_ZONE,
): string | undefined {
  if (operation === "late-payment" || (receipt.insurance && !receipt.insurance.membershipPaid) || receipt.membershipPaid === false) return undefined;
  const candidate = dayAfter(receipt.endDate);
  if (!candidate) return undefined;
  const recordedInstant = new Date(receipt.recordedAt);
  if (!Number.isFinite(recordedInstant.getTime())) return undefined;
  const collectionDay = siteToday(timeZone, recordedInstant);
  if (!collectionDay) return undefined;
  return candidate >= collectionDay ? candidate : undefined;
}

export const receiptLabels = {
  ...receiptWords.fr,
  site: "Site",
  cash: "Espèces",
  whatsapp: "Envoyer le reçu WhatsApp",
  welcome: "Envoyer la bienvenue",
  copy: "Copier le reçu",
  copied: "Reçu copié.",
  copyFailed: "Copie impossible. Sélectionnez le texte du reçu.",
} as const;

export function receiptPeriodLine(receipt: ReceiptSummary): string {
  const { startDate, endDate } = receipt.paidPeriod ?? receipt;
  return `${formatSiteDate(startDate)} – ${formatSiteDate(endDate)}`;
}

export function receiptAmountLine(receipt: ReceiptSummary, language: MessageLanguage = "fr"): string {
  const amount = formatMad(receipt.amountMinor);
  return receipt.exempt ? `${amount} (${receiptWords[language].free})` : amount;
}

export function receiptPriceLines({ priceChange, insurance, amountMinor, fees, membershipPaid, membershipFree }: Pick<ReceiptSummary, "priceChange" | "insurance" | "fees" | "membershipPaid" | "membershipFree"> & Partial<Pick<ReceiptSummary, "amountMinor">>, language: MessageLanguage = "fr"): Array<[string, string]> {
  const insuranceLabel = language === "fr" ? "Assurance" : language === "en" ? insuranceEnglish.insurance : "التأمين";
  const membershipLabel = language === "fr" ? "Abonnement" : language === "en" ? insuranceEnglish.membership : "الاشتراك";
  const notPaid = language === "fr" ? "Non encaissé dans ce reçu" : language === "en" ? insuranceEnglish.notCollected : "ما تخلصش فهاد الوصل";
  const feeLines: Array<[string,string]> = (fees ?? []).map(fee => [fee.quantity > 1 ? `${fee.name} · ${fee.quantity} × ${formatMad(fee.unitMinor)}` : fee.name, formatMad(fee.amountMinor)]);
  const insuranceLines: Array<[string, string]> = insurance || fees?.length ? [
    ...(insurance ? [[insuranceLabel, formatMad(insurance.priceMinor)] as [string,string]] : []),
    ...feeLines,
    ...((insurance?.membershipPaid ?? membershipPaid) && amountMinor && !priceChange ? [[membershipLabel, formatMad((BigInt(amountMinor) - BigInt(insurance?.priceMinor ?? "0") - feesTotal(fees)).toString())] as [string, string]] : []),
    ...(!(insurance?.membershipPaid ?? membershipPaid) ? [[membershipLabel, membershipFree ? receiptWords[language].free : notPaid] as [string, string]] : []),
  ] : [];
  if (!priceChange) return insuranceLines;
  const { lowered, amountMinor: differenceMinor } = priceDifference(priceChange);
  const words = receiptWords[language];
  const label = lowered ? words.reduction : words.supplement;
  return [
    [words.normalPrice, formatMad(priceChange.originalMinor)],
    [priceChange.offerName ? `${label} (${priceChange.offerName})` : label, formatMad(differenceMinor)],
    ...insuranceLines,
  ];
}

function formatRecordedAt(receipt: ReceiptSummary, timeZone: string): string {
  return formatSiteDateTime(receipt.recordedAt, timeZone);
}

export function receiptRecordedAt(receipt: ReceiptSummary, timeZone: string): string {
  return receipt.recordedAtText || formatRecordedAt(receipt, timeZone);
}

export function withRecordedAtText(receipt: ReceiptSummary, timeZone: unknown): ReceiptSummary {
  const recordedAtText = typeof timeZone === "string" && timeZone ? formatRecordedAt(receipt, timeZone) : "";
  return recordedAtText ? { ...receipt, recordedAtText } : receipt;
}

export function receiptText(
  receipt: ReceiptSummary,
  timeZone = MOROCCO_TIME_ZONE,
  operation: ReceiptOperation = "registration",
  { language = "fr", cancelled = false, gymName }: { language?: MessageLanguage; cancelled?: boolean; gymName?: string } = {},
): string {
  const copy = receiptWords[language];
  const line = (label: string, value: string) => `${label}${copy.separator}${value}`;
  const renewalFrom = cancelled ? undefined : receiptRenewalFrom(receipt, operation, timeZone);
  const title = receipt.exempt ? copy.freeTitle : copy.title;
  const recordedLabel = receipt.exempt ? copy.recordedFree : copy.recorded;
  const reference = receipt.paymentId
    ? `${copy.receipt} ${receipt.receiptNumber ?? receipt.paymentId}`
    : `${copy.exempt} · ${receipt.exempt ? copy.free : receiptLabels.cash}`;
  return [
    ...(cancelled ? [copy.cancelled] : []),
    `${title} — ${(() => { const gym = (gymName ?? receipt.gymName)?.trim(); return gym && gym !== receipt.site.name ? `${gym} · ${receipt.site.name}` : gym || receipt.site.name; })()}`,
    ...(receipt.namesCopiedOn ? [line(language === "fr" ? "Noms repris le" : language === "en" ? receiptSnapshotEnglish.namesCopiedOn : "الأسماء تسجلات نهار", formatSiteDate(receipt.namesCopiedOn))] : []),
    ...(receipt.collectorName ? [line(language === "fr" ? "Encaissé par" : language === "en" ? receiptSnapshotEnglish.collector : "تخلص عند", receipt.collectorName)] : []),
    line(copy.member, `${memberFullName(receipt.member)} (${memberReference(receipt.member)})`),
    line(copy.plan, `${receipt.plan.name} · ${receipt.plan.durationMonths} ${copy.months(receipt.plan.durationMonths)}`),
    line(copy.period, receiptPeriodLine(receipt)),
    line(copy.membershipEnds, formatSiteDate(receipt.endDate)),
    ...(renewalFrom ? [line(copy.renewalFrom, formatSiteDate(renewalFrom))] : []),
    ...receiptPriceLines(receipt, language).map(([label, value]) => line(label, value)),
    line(copy.amount, receiptAmountLine(receipt, language)),
    `${reference} · ${recordedLabel} ${receiptRecordedAt(receipt, timeZone)}`,
  ].join("\n");
}
