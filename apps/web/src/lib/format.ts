export const MOROCCO_TIME_ZONE = "Africa/Casablanca";

export function formatSiteDateTime(
  instant: string | Date,
  timeZone: string,
  locale = "fr-MA",
): string {
  if (typeof instant === "string" && !/(?:Z|[+-]\d{2}:\d{2})$/i.test(instant)) return "";
  const date = typeof instant === "string" ? new Date(instant) : instant;
  if (!Number.isFinite(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat(locale, {
      timeZone,
      dateStyle: "short",
      timeStyle: "medium",
    }).format(date);
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    return "";
  }
}

export function formatSiteDate(date: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  return parts ? `${parts[3]}/${parts[2]}/${parts[1]}` : "";
}

export function groupDecimalDigits(digits: string): string {
  const firstGroupLength = digits.length % 3 || 3;
  const groups = [digits.slice(0, firstGroupLength)];
  for (let offset = firstGroupLength; offset < digits.length; offset += 3) {
    groups.push(digits.slice(offset, offset + 3));
  }
  return groups.join("\u00a0");
}

export function formatMad(amountMinor: string, currency = "MAD"): string {
  if (!/^\d+$/.test(amountMinor)) return "";
  const digits = amountMinor.padStart(3, "0");
  const whole = groupDecimalDigits(digits.slice(0, -2));
  return `${whole},${digits.slice(-2)}\u00a0${currency}`;
}

export function formatPrice(price: string, currency?: string): string {
  return /^\d+\.\d{2}$/.test(price) ? formatMad(price.replace(".", ""), currency) : "";
}
