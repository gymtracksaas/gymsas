import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import { asRecord } from "../../../lib/record.ts";
import { formatSiteDate } from "../../../lib/format.ts";
import { receiptNumberField } from "../deadlines/receipt-number.ts";

export type InsuranceSummary = { status: "paid" | "unpaid" | "expired" | "lifetime"; endsOn: string | null; nextStartsOn?: string };
export type InsuranceHistoryRow = { id: string; kind: "once" | "yearly" | "calendar"; startsOn: string; endsOn: string | null;
  cancelled: boolean; paymentId: string | null; receiptNumber?: string; priceMinor: string | null };
export type InsuranceHistory = { items: InsuranceHistoryRow[]; nextAfterId: string | null };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function parseInsuranceSummary(value: unknown): InsuranceSummary {
  const row = asRecord(value);
  if (!row || (row.status !== "paid" && row.status !== "unpaid" && row.status !== "expired" && row.status !== "lifetime")) throw new Error("Invalid insurance summary");
  const endsOn = row.endsOn;
  const nextStartsOn = row.nextStartsOn ?? null;
  if (nextStartsOn !== null && !validCalendarDate(nextStartsOn)) throw new Error("Invalid insurance start");
  const next = nextStartsOn === null ? {} : { nextStartsOn };
  if (row.status === "paid" || row.status === "expired") {
    if (!validCalendarDate(endsOn)) throw new Error("Invalid insurance end");
    return { status: row.status, endsOn, ...next };
  }
  if (endsOn !== null) throw new Error("Unexpected insurance end");
  return { status: row.status, endsOn, ...next };
}

function parseInsuranceRow(value: unknown): InsuranceHistoryRow {
  const row = asRecord(value);
  if (!row || typeof row.id !== "string" || !UUID.test(row.id) || typeof row.cancelled !== "boolean"
    || (row.kind !== "once" && row.kind !== "yearly" && row.kind !== "calendar") || !validCalendarDate(row.startsOn)) throw new Error("Invalid insurance history");
  const endsOn = row.endsOn;
  if (row.kind === "once" ? endsOn !== null : !validCalendarDate(endsOn) || endsOn < row.startsOn) throw new Error("Invalid insurance period");
  if (endsOn !== null && !validCalendarDate(endsOn)) throw new Error("Invalid insurance period");
  const paymentId = row.paymentId;
  const priceMinor = row.priceMinor;
  if (paymentId === null && priceMinor === null) return { id: row.id, kind: row.kind, startsOn: row.startsOn, endsOn, cancelled: row.cancelled, paymentId, priceMinor };
  if (typeof paymentId !== "string" || !UUID.test(paymentId) || typeof priceMinor !== "string" || !/^[1-9][0-9]{0,18}$/.test(priceMinor)) throw new Error("Invalid insurance payment");
  return { id: row.id, kind: row.kind, startsOn: row.startsOn, endsOn, cancelled: row.cancelled, paymentId, ...receiptNumberField(row.receiptNumber), priceMinor };
}

export function parseInsuranceHistory(value: unknown): InsuranceHistory {
  const row = asRecord(value);
  if (!row || !Array.isArray(row.items) || row.items.length > 20) throw new Error("Invalid insurance history");
  const items = row.items.map(parseInsuranceRow);
  const nextAfterId = row.nextAfterId;
  if (nextAfterId !== null && (typeof nextAfterId !== "string" || items.length !== 20 || items.at(-1)?.id !== nextAfterId)) throw new Error("Invalid insurance history cursor");
  return { items, nextAfterId };
}

export function insuranceStatusText(summary: InsuranceSummary): string {
  if (summary.status === "lifetime") return "Assurée à vie";
  if (summary.status === "paid") {
    const until = `Assurée jusqu’au ${formatSiteDate(summary.endsOn ?? "")}`;
    return summary.nextStartsOn ? `${until}, puis dès le ${formatSiteDate(summary.nextStartsOn)}` : until;
  }
  if (summary.nextStartsOn) return `Assurée à partir du ${formatSiteDate(summary.nextStartsOn)}`;
  if (summary.status === "expired") return `Assurance expirée le ${formatSiteDate(summary.endsOn ?? "")}`;
  return "Non assurée aujourd’hui";
}
