import { parseFeeConfirmation, type FeeConfirmation } from './fee-confirmation.ts';
import { validCalendarDate } from "../../../lib/api/timestamp.ts";

export interface QuoteLine {
  kind: string;
  label: string | null;
  quantity: number;
  amountMinor: string;
}

export interface Quote {
  version: string;
  lines: QuoteLine[];
  totalMinor: string;
}

export interface QuoteChange {
  siteId: string;
  siteName?: string;
  startDate: string;
  endDate: string;
  quote: Quote;
  feeConfirmation?: FeeConfirmation;
}

const VERSION = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOTAL = /^(0|[1-9][0-9]{0,18})$/;
const AMOUNT = /^-?(0|[1-9][0-9]{0,18})$/;

function object(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("Invalid quote");
  return value as Record<string, unknown>;
}

export function isQuoteVersion(value: unknown): value is string {
  return typeof value === "string" && VERSION.test(value);
}

function parseLine(value: unknown): QuoteLine {
  const { kind, label, quantity, amountMinor } = object(value);
  if (typeof kind !== "string" || (label !== null && typeof label !== "string") ||
    typeof quantity !== "number" || !Number.isSafeInteger(quantity) || quantity < 1 ||
    typeof amountMinor !== "string" || !AMOUNT.test(amountMinor)) throw new Error("Invalid quote line");
  return { kind, label, quantity, amountMinor };
}

export function parseQuote(value: unknown): Quote {
  const { version, lines, totalMinor } = object(value);
  if (!isQuoteVersion(version) || !Array.isArray(lines) || lines.length === 0 ||
    typeof totalMinor !== "string" || !TOTAL.test(totalMinor)) throw new Error("Invalid quote");
  return { version, lines: lines.map(parseLine), totalMinor };
}

export function quoteField(value: unknown): { quote?: Quote } {
  return value === undefined || value === null ? {} : { quote: parseQuote(value) };
}

export function parseQuoteChange(value: unknown): QuoteChange | null {
  if (typeof value !== "object" || value === null || !("quoteChanged" in value)) return null;
  const { siteId, startDate, endDate, quote, feeConfirmation } = object(value.quoteChanged);
  if (typeof siteId !== "string" || !UUID.test(siteId) || !validCalendarDate(startDate) ||
    !validCalendarDate(endDate) || endDate < startDate) throw new Error("Invalid quote change");
  return { siteId, startDate, endDate, quote: parseQuote(quote), ...(feeConfirmation === undefined ? {} : { feeConfirmation: parseFeeConfirmation(feeConfirmation) }) };
}

export function quoteLineLabel(line: QuoteLine): string {
  const label = line.label ?? "Abonnement";
  return line.quantity > 1 ? `${label} × ${line.quantity}` : label;
}

export function dayAfter(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}
