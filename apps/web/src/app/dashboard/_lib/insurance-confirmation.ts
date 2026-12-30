import { postedFees, type FeeFields } from './fee-confirmation.ts';
import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import { isQuoteVersion, parseQuote, type Quote } from "./quote.ts";

export interface InsuranceTerms {
  required: boolean;
  selected: boolean;
  kind: "once" | "yearly" | "calendar";
  priceMinor: string;
  startsOn: string;
  endsOn: string | null;
}

export interface InsuranceSelection {
  insurance: InsuranceTerms;
  quote: Quote;
  version: string;
}

export type InsuranceConfirmation = InsuranceSelection & { alternative?: InsuranceSelection };
export type InsuranceFields = FeeFields & { includeInsurance?: boolean; insuranceVersion?: string };
const POSITIVE_MINOR = /^[1-9][0-9]{0,11}$/;

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid insurance confirmation");
  return value as Record<string, unknown>;
}

function selection(value: unknown): InsuranceSelection {
  const row = object(value);
  const { required, selected, kind, priceMinor, startsOn, endsOn } = object(row.insurance);
  if (typeof required !== "boolean" || typeof selected !== "boolean" || (required && !selected) ||
    (kind !== "once" && kind !== "yearly" && kind !== "calendar") ||
    typeof priceMinor !== "string" || !POSITIVE_MINOR.test(priceMinor) ||
    !validCalendarDate(startsOn) || (endsOn !== null && (!validCalendarDate(endsOn) || endsOn < startsOn)) ||
    (kind === "once") !== (endsOn === null) || !isQuoteVersion(row.version)) {
    throw new Error("Invalid insurance terms");
  }
  const quote = parseQuote(row.quote);
  if (quote.lines.reduce((total, line) => total + BigInt(line.amountMinor), BigInt(0)) !== BigInt(quote.totalMinor)) throw new Error("Invalid insurance quote total");
  const lines = quote.lines.filter(line => line.kind === "insurance");
  if ((selected && (lines.length !== 1 || lines[0]?.amountMinor !== priceMinor)) || (!selected && lines.length !== 0)) {
    throw new Error("Invalid insurance line");
  }
  return { insurance: { required, selected, kind, priceMinor, startsOn, endsOn }, quote, version: row.version };
}

export function parseInsuranceConfirmation(value: unknown): InsuranceConfirmation {
  const row = object(value);
  const primary = selection(row);
  if (row.alternative === undefined) {
    if (!primary.insurance.required) throw new Error("Missing optional alternative");
    return primary;
  }
  const alternative = selection(row.alternative);
  const { selected, ...terms } = primary.insurance;
  const { selected: otherSelected, ...otherTerms } = alternative.insurance;
  if (terms.required || selected === otherSelected || JSON.stringify(terms) !== JSON.stringify(otherTerms)) {
    throw new Error("Invalid insurance alternative");
  }
  return { ...primary, alternative };
}

export function postedInsurance(data: FormData): InsuranceFields | null {
  const fees = postedFees(data);
  if (!fees) return null;
  const include = data.get("includeInsurance");
  const version = data.get("insuranceVersion");
  if ((include === null || include === "") && (version === null || version === "")) return fees;
  if (include !== "true" && include !== "false") return null;
  if (version !== null && version !== "" && !isQuoteVersion(version)) return null;
  return { ...fees, includeInsurance: include === "true", ...(isQuoteVersion(version) ? { insuranceVersion: version } : {}) };
}
