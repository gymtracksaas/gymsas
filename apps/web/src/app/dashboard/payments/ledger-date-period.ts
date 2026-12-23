import { formatSiteDate, MOROCCO_TIME_ZONE } from "../../../lib/format.ts";

export const ledgerRanges = ["Aujourd’hui", "Hier", "Cette semaine", "Ce mois"] as const;
export type LedgerRange = (typeof ledgerRanges)[number];

export function ledgerRangeDates(range: LedgerRange, now = new Date()) {
  const today = new Intl.DateTimeFormat("sv-SE", { timeZone: MOROCCO_TIME_ZONE }).format(now);
  const start = new Date(today + "T00:00:00Z");
  if (range === "Hier") start.setUTCDate(start.getUTCDate() - 1);
  if (range === "Cette semaine") start.setUTCDate(start.getUTCDate() - (start.getUTCDay() + 6) % 7);
  if (range === "Ce mois") start.setUTCDate(1);
  const from = start.toISOString().slice(0, 10);
  return { from, to: range === "Hier" ? from : today };
}

export function ledgerPeriod(fromDate?: string, toDate?: string): string {
  const from = fromDate && formatSiteDate(fromDate);
  const to = toDate && formatSiteDate(toDate);
  if (from && to) return from === to ? from : `du ${from} au ${to}`;
  if (from) return `depuis le ${from}`;
  if (to) return `jusqu’au ${to}`;
  return "Toutes les dates";
}
