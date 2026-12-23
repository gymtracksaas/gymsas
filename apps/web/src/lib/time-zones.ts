export interface TimeZoneOption {
  readonly value: string;
  readonly label: string;
  readonly detail: string;
}

export const DEFAULT_TIME_ZONE = "Africa/Casablanca";
export const TIME_ZONE_PAGE_SIZE = 50;

const TIME_ZONE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "Africa/Casablanca": ["morocco", "maroc"],
};

let cachedZones: readonly string[] | null = null;

export function supportedTimeZones(): readonly string[] {
  if (cachedZones !== null) return cachedZones;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.supportedValuesOf === "function") {
      cachedZones = Intl.supportedValuesOf("timeZone");
      return cachedZones;
    }
  } catch {
  }
  cachedZones = [];
  return cachedZones;
}

export function formatTimeZoneLabel(zone: string): string {
  return zone.replaceAll("_", " ");
}

export function toTimeZoneOption(zone: string): TimeZoneOption {
  const aliases = TIME_ZONE_ALIASES[zone];
  const detail =
    zone === "Africa/Casablanca"
      ? "Morocco / Maroc · Africa/Casablanca"
      : aliases && aliases.length > 0
        ? `${aliases.join(" / ")} · ${zone}`
        : zone;
  return {
    value: zone,
    label: formatTimeZoneLabel(zone),
    detail,
  };
}

function normalizeSearchText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/\s+/g, " ")
    .trim();
}

function scoreTimeZone(zone: string, normalizedQuery: string): number {
  const normalizedZone = normalizeSearchText(zone);
  const slashIndex = normalizedZone.lastIndexOf("/");
  const city = slashIndex >= 0 ? normalizedZone.slice(slashIndex + 1) : normalizedZone;
  const aliases = TIME_ZONE_ALIASES[zone] ?? [];

  if (normalizedZone === normalizedQuery || city === normalizedQuery) return 0;
  if (aliases.some((alias) => alias === normalizedQuery)) return 1;
  if (city.startsWith(normalizedQuery)) return 2;
  if (aliases.some((alias) => alias.startsWith(normalizedQuery))) return 3;
  if (normalizedZone.startsWith(normalizedQuery)) return 4;
  if (city.includes(normalizedQuery)) return 5;
  if (aliases.some((alias) => alias.includes(normalizedQuery))) return 6;
  if (normalizedZone.includes(normalizedQuery)) return 7;

  const compactZone = normalizedZone.replace(/[\s/]+/g, " ");
  if (compactZone.includes(normalizedQuery)) return 8;
  return -1;
}

export function searchTimeZones(
  zones: readonly string[],
  query: string,
  currentValue?: string,
): string[] {
  const pool =
    currentValue && !zones.includes(currentValue) ? [currentValue, ...zones] : zones;
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length === 0) {
    if (!currentValue) return [...pool];
    return [currentValue, ...pool.filter((zone) => zone !== currentValue)];
  }

  const scored: { zone: string; score: number }[] = [];
  for (const zone of pool) {
    const score = scoreTimeZone(zone, normalizedQuery);
    if (score >= 0) scored.push({ zone, score });
  }
  scored.sort((a, b) => a.score - b.score || a.zone.localeCompare(b.zone));
  return scored.map((entry) => entry.zone);
}

export function pageOfTimeZones(
  matches: readonly string[],
  page: number,
  pageSize: number = TIME_ZONE_PAGE_SIZE,
): { items: TimeZoneOption[]; hasMore: boolean } {
  const start = page * pageSize;
  const slice = matches.slice(start, start + pageSize);
  return {
    items: slice.map(toTimeZoneOption),
    hasMore: start + slice.length < matches.length,
  };
}
