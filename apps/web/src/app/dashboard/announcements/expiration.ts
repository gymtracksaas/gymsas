import { MOROCCO_TIME_ZONE } from "@/lib/format";
import { dateFormat } from "./contracts";

const localTime = new Intl.DateTimeFormat("sv-SE", {
  timeZone: MOROCCO_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

export function previewExpiration(value: string) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
  const wallTime = Date.parse(value + ":00Z");
  if (!Number.isFinite(wallTime)) return null;
  const matches = [0, 1].map(hours => new Date(wallTime - hours * 3600000))
    .filter(date => localTime.format(date).replace(" ", "T") === value);
  const [instant] = matches;
  if (matches.length !== 1 || !instant || instant.getTime() <= Date.now()) return null;
  return { iso: instant.toISOString(), label: dateFormat.format(instant) };
}
