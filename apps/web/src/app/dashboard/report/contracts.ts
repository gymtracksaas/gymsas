import { MOROCCO_TIME_ZONE } from "../../../lib/format.ts";
import { asRecord } from "../../../lib/record.ts";

export const REPORT_PATH = "/dashboard/report";
export const REPORT_LIST_PATH = "/dashboard/report/list";
const MONTH_CHOICES = 24;

export interface ReportMoney { count: number; amountMinor: string }
export interface ReportItem extends ReportMoney { id: string; name: string }
export interface ReportNumbers {
  collected: { amountMinor: string; paid: ReportMoney; cancelled: ReportMoney };
  membershipsMinor: string;
  insurance: ReportMoney | null;
  fees: { amountMinor: string; items: ReportItem[] } | null;
  offers: ReportItem[] | null;
  cashReturned: ReportMoney | null;
  cashToReturn: ReportMoney | null;
  unpaid: ReportMoney | null;
  unpaidArchived: ReportMoney | null;
  registrations: number;
  importedMembers: number;
  renewals: number;
  plans: ReportItem[];
  returns: number | null;
  departures: { count: number; reasons: { reason: string; count: number }[] } | null;
  automaticArchives: number | null;
  cashDifferences: ReportMoney | null;
}
interface ReportSites { total: ReportNumbers; sites: { id: string; report: ReportNumbers }[] }
export interface MonthlyReport extends ReportSites {
  month: string;
  finished: boolean;
  hasInsurance: boolean;
  previous: ReportSites & { month: string; days: number | null };
}
export interface ReportLine {
  sourceId: string;
  metric: string;
  siteId: string;
  occurredAt: string;
  itemId: string | null;
  label: string | null;
  amountMinor: string;
  member: { id: string; name: string; code: string } | null;
  person: string | null;
}
export interface ReportList {
  available: boolean;
  lines: number;
  count: number;
  amountMinor: string;
  offset: number;
  limit: number;
  items: ReportLine[];
}

const invalid = (): never => { throw new Error("Invalid monthly report"); };
const record = (value: unknown) => asRecord(value) ?? invalid();
const text = (value: unknown) => typeof value === "string" ? value : invalid();
const flag = (value: unknown) => typeof value === "boolean" ? value : invalid();
const whole = (value: unknown) => typeof value === "number" && Number.isSafeInteger(value) ? value : invalid();
const natural = (value: unknown) => whole(value) >= 0 ? whole(value) : invalid();
const minor = (value: unknown) => /^(?:0|-?[1-9]\d{0,24})$/.test(text(value)) ? text(value) : invalid();
const month = (value: unknown) => isReportMonth(value) ? value : invalid();
const list = <T>(value: unknown, read: (item: unknown) => T): T[] => Array.isArray(value) ? value.map(read) : invalid();
const maybe = <T>(value: unknown, read: (item: unknown) => T): T | null => value === null ? null : read(value);

function money(value: unknown): ReportMoney {
  const raw = record(value);
  return { count: whole(raw.count), amountMinor: minor(raw.amountMinor) };
}

function item(value: unknown): ReportItem {
  const raw = record(value);
  return { id: text(raw.id), name: text(raw.name), ...money(raw) };
}

function numbers(value: unknown): ReportNumbers {
  const raw = record(value);
  const collected = record(raw.collected);
  return {
    collected: { amountMinor: minor(collected.amountMinor), paid: money(collected.paid), cancelled: money(collected.cancelled) },
    membershipsMinor: minor(raw.membershipsMinor),
    insurance: maybe(raw.insurance, money),
    fees: maybe(raw.fees, (fees) => ({ amountMinor: minor(record(fees).amountMinor), items: list(record(fees).items, item) })),
    offers: maybe(raw.offers, (offers) => list(offers, item)),
    cashReturned: maybe(raw.cashReturned, money),
    cashToReturn: maybe(raw.cashToReturn, money),
    unpaid: maybe(raw.unpaid, money),
    unpaidArchived: maybe(raw.unpaidArchived, money),
    registrations: natural(raw.registrations),
    importedMembers: natural(raw.importedMembers),
    renewals: natural(raw.renewals),
    plans: list(raw.plans, item),
    returns: maybe(raw.returns, natural),
    departures: maybe(raw.departures, (departures) => ({
      count: natural(record(departures).count),
      reasons: list(record(departures).reasons, (reason) => ({ reason: text(record(reason).reason), count: natural(record(reason).count) })),
    })),
    automaticArchives: maybe(raw.automaticArchives, natural),
    cashDifferences: maybe(raw.cashDifferences, money),
  };
}

function bySite(raw: Record<string, unknown>): ReportSites {
  return {
    total: numbers(raw.total),
    sites: list(raw.sites, (site) => ({ id: text(record(site).id), report: numbers(record(site).report) })),
  };
}

export function parseMonthlyReport(value: unknown): MonthlyReport {
  const raw = record(value);
  const previous = record(raw.previous);
  return {
    month: month(raw.month),
    finished: flag(raw.finished),
    hasInsurance: flag(raw.hasInsurance),
    ...bySite(raw),
    previous: { month: month(previous.month), days: maybe(previous.days, natural), ...bySite(previous) },
  };
}

export function parseReportList(value: unknown): ReportList {
  const raw = record(value);
  return {
    available: flag(raw.available),
    lines: natural(raw.lines),
    count: whole(raw.count),
    amountMinor: minor(raw.amountMinor),
    offset: natural(raw.offset),
    limit: natural(raw.limit),
    items: list(raw.items, (line) => {
      const entry = record(line);
      return {
        sourceId: text(entry.sourceId),
        metric: text(entry.metric),
        siteId: text(entry.siteId),
        occurredAt: text(entry.occurredAt),
        itemId: maybe(entry.itemId, text),
        label: maybe(entry.label, text),
        amountMinor: minor(entry.amountMinor),
        member: maybe(entry.member, (member) => ({
          id: text(record(member).id), name: text(record(member).name), code: text(record(member).code),
        })),
        person: maybe(entry.person, text),
      };
    }),
  };
}

export function isReportMonth(value: unknown): value is string {
  return typeof value === "string" && /^20\d{2}-(?:0[1-9]|1[0-2])$/.test(value);
}

export function currentMonth(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", { year: "numeric", month: "2-digit", timeZone: MOROCCO_TIME_ZONE }).formatToParts(now);
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}`;
}

export function monthBefore(value: string, count = 1): string {
  const [year = 0, number = 1] = value.split("-").map(Number);
  const index = year * 12 + number - 1 - count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function monthLabel(value: string): string {
  return new Intl.DateTimeFormat("fr-MA", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}-01T00:00:00Z`));
}

export function monthChoices(selected: string, now = new Date()): string[] {
  const current = currentMonth(now);
  const months = Array.from({ length: MONTH_CHOICES }, (_, index) => monthBefore(current, index));
  return months.includes(selected) ? months : [...months, selected].sort((left, right) => right.localeCompare(left));
}

export function reportHref(path: string, organizationId: string, values: Record<string, string | number | null | undefined>): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries({ ...values, organization: organizationId })) {
    if (value !== undefined && value !== null && value !== "") query.set(name, String(value));
  }
  return `${path}?${query}`;
}

export function changePercent(current: string | number, before: string | number): string | null {
  const now = BigInt(current);
  const then = BigInt(before);
  const zero = BigInt(0);
  if (then <= zero || now < zero) return null;
  if (now === then) return "Stable";
  const more = now > then;
  const gap = more ? now - then : then - now;
  const percent = (gap * BigInt(200) + then) / (then * BigInt(2));
  if (percent === zero) return more ? "Moins de 1\u00a0% de plus" : "Moins de 1\u00a0% de moins";
  return `${more ? "+" : "\u2212"}${percent}\u00a0%`;
}

export function isEmptyMonth(report: ReportNumbers): boolean {
  const moneyRows = [
    report.collected.paid, report.collected.cancelled, report.cashReturned, report.cashToReturn,
    report.unpaid, report.unpaidArchived, report.cashDifferences,
  ];
  return moneyRows.every((value) => !value || value.count === 0)
    && [report.registrations, report.importedMembers, report.renewals, report.returns, report.departures?.count, report.automaticArchives]
      .every((value) => !value)
    && report.plans.length === 0;
}

const numberDetails = {
  collected: { title: "Encaissé", kind: "money" },
  memberships: { title: "Argent des abonnements", kind: "money", item: true },
  insurance: { title: "Assurance", kind: "money" },
  fees: { title: "Frais", kind: "money", item: true },
  offers: { title: "Offres", kind: "used", item: true },
  "cash-returned": { title: "Argent rendu", kind: "money" },
  "cash-to-return": { title: "Reste à rendre", kind: "money" },
  unpaid: { title: "Impayés", kind: "money" },
  "unpaid-archived": { title: "Impayés des membres archivés", kind: "money" },
  registrations: { title: "Inscriptions", kind: "count" },
  "imported-members": { title: "Membres importés", kind: "count" },
  renewals: { title: "Renouvellements", kind: "count" },
  plans: { title: "Abonnements vendus", kind: "count", item: true },
  returns: { title: "Retours", kind: "count" },
  departures: { title: "Départs", kind: "count", item: true },
  "automatic-archives": { title: "Archivages automatiques", kind: "count" },
  "cash-differences": { title: "Écarts de caisse", kind: "money" },
} as const satisfies Record<string, { title: string; kind: "money" | "count" | "used"; item?: true }>;

export type ReportNumber = keyof typeof numberDetails;
export const isReportNumber = (value: unknown): value is ReportNumber =>
  typeof value === "string" && Object.hasOwn(numberDetails, value);
export const reportNumber = (value: ReportNumber): { title: string; kind: "money" | "count" | "used"; item?: true } => numberDetails[value];

const lineWords: Record<string, string> = {
  paid: "Paiement",
  cancelled: "Annulation d’un paiement",
  cash_returned: "Argent rendu",
  cash_due: "Argent à rendre",
  unpaid: "Abonnement non payé",
  unpaid_archived: "Abonnement non payé",
  registration: "Inscription",
  registration_imported: "Membre importé",
  renewal: "Renouvellement",
  return: "Membre réactivé",
  archive_automatic: "Archivage automatique",
  insurance: "Assurance",
};
const paymentMetrics = new Set(["membership_money", "offer", "fee", "insurance"]);

export function lineDetail(line: ReportLine, reasons: Record<string, string>): string {
  if (line.metric === "departure") return `Départ : ${(line.itemId && reasons[line.itemId]) || "motif non précisé"}`;
  if (line.metric === "cash_difference") {
    const words = line.amountMinor.startsWith("-") ? "Il manquait de l’argent" : "Il y avait trop d’argent";
    return line.person ? `${words} · caisse de ${line.person}` : words;
  }
  const words = lineWords[line.metric] ?? line.label ?? "Opération";
  return paymentMetrics.has(line.metric) && line.amountMinor.startsWith("-") ? `${words} · annulation` : words;
}

export type ReportFormat = "pdf" | "csv";
export const reportFileName = (month: string, format: ReportFormat) => `gymtrack-rapport-${month}.${format}`;

export function reportFileFailure(status: number): string {
  if (status === 401) return "Votre session est terminée. Reconnectez-vous.";
  if (status === 403) return "Seul le propriétaire de la salle peut télécharger le rapport.";
  return "Le fichier n’a pas pu être préparé. Réessayez dans un instant.";
}
