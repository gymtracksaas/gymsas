import { formatMad, formatSignedMad, formatSiteDate, formatSiteDateTime, MOROCCO_TIME_ZONE } from "../../../lib/format.ts";
import { parseReceiptSnapshot } from "../deadlines/receipt-number.ts";
import { collectedWords, receiptWords, type MessageLanguage } from "../_components/member-message/texts.ts";
import { detailedReceiptEnglish } from "../_components/member-message/english.ts";

export function isReceiptNumber(value: unknown): value is string {
  return typeof value === "string" && /^[1-9][0-9]{2,18}$/.test(value) && BigInt(value) <= BigInt("9223372036854775807");
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MINOR = /^-?\d{1,19}$/;
function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid receipt");
  return value as Record<string, unknown>;
}
function string(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw Error("Invalid receipt text");
  return value;
}
function nullable(value: unknown): string | null {
  return value === null ? null : string(value);
}
function date(value: unknown): string | null {
  const result = nullable(value);
  if (result !== null && !DATE.test(result)) throw Error("Invalid receipt date");
  return result;
}
function timestamp(value: unknown): string {
  const text = string(value);
  if (!Number.isFinite(Date.parse(text))) throw Error("Invalid receipt timestamp");
  return text;
}
function money(value: unknown): string {
  const result = string(value);
  if (!MINOR.test(result)) throw Error("Invalid receipt amount");
  return result;
}

export function parseDetailedReceipt(value: unknown) {
  const row = record(value);
  if (!isReceiptNumber(row.receiptNumber) || !UUID.test(string(row.memberId)) || !UUID.test(string(row.paymentId))
    || typeof row.membershipFree !== "boolean" || typeof row.membershipPaid !== "boolean"
    || !Array.isArray(row.lines) || row.lines.length < 1 || row.lines.length > 24) throw Error("Invalid detailed receipt");
  const lines = row.lines.map(value => {
    const line = record(value);
    if (typeof line.quantity !== "number" || !Number.isSafeInteger(line.quantity) || line.quantity < 1 ||
      !["membership","discount","supplement","insurance","fee"].includes(String(line.kind))) throw Error("Invalid receipt line");
    const unitMinor = money(line.unitMinor), amountMinor = money(line.amountMinor);
    if (BigInt(unitMinor) * BigInt(line.quantity) !== BigInt(amountMinor)) throw Error("Invalid receipt line total");
    return { kind: string(line.kind), label: string(line.label), quantity: line.quantity, unitMinor, amountMinor, startsOn: date(line.startsOn), endsOn: date(line.endsOn) };
  });
  const amountMinor = money(row.amountMinor);
  if (BigInt(amountMinor) <= BigInt(0) || lines.reduce((sum,line) => sum + BigInt(line.amountMinor),BigInt(0)) !== BigInt(amountMinor))
    throw Error("Invalid receipt total");
  const replacementNumber = row.replacementNumber;
  if (replacementNumber !== null && !isReceiptNumber(replacementNumber)) throw Error("Invalid replacement");
  const timezone = new Intl.DateTimeFormat("fr-MA",{timeZone:string(row.timezone)}).resolvedOptions().timeZone;
  return {
    receiptNumber: row.receiptNumber, memberId: string(row.memberId), paymentId: string(row.paymentId),
    memberName: string(row.memberName), memberCode: nullable(row.memberCode), gymName: string(row.gymName),
    siteName: string(row.siteName), collectorName: string(row.collectorName), planName: nullable(row.planName),
    periodStart: date(row.periodStart), periodEnd: date(row.periodEnd), membershipFree: row.membershipFree,
    membershipPaid: row.membershipPaid, namesCopiedOn: date(row.namesCopiedOn), amountMinor,
    recordedAt: timestamp(row.recordedAt), receivedAt: timestamp(row.receivedAt), timezone,
    cancelledAt: row.cancelledAt === null ? null : timestamp(row.cancelledAt),
    replacementNumber, phone: nullable(row.phone), lines,
  };
}

export type DetailedReceipt = ReturnType<typeof parseDetailedReceipt>;

export function immediateReceipt(snapshot: unknown, payment: {
  memberId: string; paymentId: string; amountMinor: string; recordedAt: unknown; receivedAt: unknown; cancelledAt?: unknown;
  lines: ReadonlyArray<Pick<DetailedReceipt["lines"][number], "kind" | "label" | "quantity" | "unitMinor" | "amountMinor"> & { startsOn?: string; endsOn?: string | null }>;
}): { detail?: DetailedReceipt } {
  if (!snapshot) return {};
  return { detail: parseDetailedReceipt({
    ...parseReceiptSnapshot(snapshot), ...payment, timezone: MOROCCO_TIME_ZONE,
    membershipPaid: false, cancelledAt: payment.cancelledAt ?? null, replacementNumber: null, phone: null,
    lines: payment.lines.map(line => ({ startsOn: null, endsOn: null, ...line })),
  }) };
}

export function receiptPageValidator(search: { number?: string; memberId?: string; before?: string }) {
  return (value: unknown) => {
    const row = record(value);
    if (!Array.isArray(row.items) || row.items.length > (search.number ? 1 : 25)) throw Error("Invalid receipt page");
    const items = row.items.map(parseDetailedReceipt);
    if (items.some((item,index) => (search.number && item.receiptNumber !== search.number) ||
        (search.memberId && item.memberId !== search.memberId) ||
        (search.before && BigInt(item.receiptNumber) >= BigInt(search.before)) ||
        (index > 0 && BigInt(items[index-1].receiptNumber) <= BigInt(item.receiptNumber)))) throw Error("Invalid receipt scope");
    const nextBefore = row.nextBefore;
    if (nextBefore !== null && (!isReceiptNumber(nextBefore) || search.number || items.length !== 25 || nextBefore !== items.at(-1)?.receiptNumber))
      throw Error("Invalid receipt cursor");
    return { items, nextBefore };
  };
}

const fixedLineWords: Record<string, ((language: MessageLanguage) => string) | undefined> = {
  insurance: language => collectedWords[language].insurance,
  discount: language => receiptWords[language].reduction,
  supplement: language => receiptWords[language].supplement,
};

function lineLabel({ kind, label }: DetailedReceipt["lines"][number], language: MessageLanguage): string {
  const words = fixedLineWords[kind];
  return words && label === words("fr") ? words(language) : label;
}

export function detailedReceiptText(receipt: DetailedReceipt, language: MessageLanguage = "fr"): string {
  const words = receiptWords[language], collected = collectedWords[language];
  const extra = language === "en" ? detailedReceiptEnglish : language === "darija" ?
    { cancelled: "Lkhlass tlgha", replacement: "Reçu jdid", collector: "Khelles 3nd", free: "Abonnement fabor", copied: "Tsma n9el nhar" } :
    { cancelled: "Annulé", replacement: "Reçu de remplacement", collector: "Encaissé par", free: "Abonnement gratuit", copied: "Noms repris le" };
  const output = [
    ...(receipt.cancelledAt ? [extra.cancelled + " — " + formatSiteDateTime(receipt.cancelledAt,receipt.timezone),
      ...(receipt.replacementNumber ? [extra.replacement + " " + receipt.replacementNumber] : [])] : []),
    words.title + " n° " + receipt.receiptNumber,
    receipt.gymName + " · " + receipt.siteName,
    words.member + words.separator + receipt.memberName + (receipt.memberCode ? " (" + receipt.memberCode + ")" : ""),
    ...(receipt.planName ? [words.plan + words.separator + receipt.planName] : []),
    ...(receipt.membershipFree ? [extra.free] : []),
    ...(receipt.periodStart && receipt.periodEnd ? [words.period + words.separator + formatSiteDate(receipt.periodStart) + " – " + formatSiteDate(receipt.periodEnd)] : []),
    ...(receipt.planName && !receipt.membershipFree && !receipt.membershipPaid ? [collected.membership + words.separator + collected.notCollected] : []),
    ...receipt.lines.map(line => lineLabel(line, language) + (line.quantity > 1 ? " ×" + line.quantity + " (" + formatSignedMad(line.unitMinor) + ")" : "") +
      words.separator + formatSignedMad(line.amountMinor) + (line.startsOn ? " · " + formatSiteDate(line.startsOn) + (line.endsOn ? " – " + formatSiteDate(line.endsOn) : " (" + collected.lifetime + ")") : "")),
    words.amount + words.separator + formatMad(receipt.amountMinor),
    words.recorded + words.separator + formatSiteDateTime(receipt.receivedAt, receipt.timezone),
    extra.collector + words.separator + receipt.collectorName,
    ...(receipt.namesCopiedOn ? [extra.copied + words.separator + formatSiteDate(receipt.namesCopiedOn)] : []),
  ];
  return output.join("\n");
}
