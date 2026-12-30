import { isQuoteVersion } from "./quote.ts";

export type FeeChoice = { id: string; name: string; priceMinor: string; required: boolean; repeatable: boolean; noPayment: boolean };
export type FeeConfirmation = { choices: FeeChoice[]; version: string };
export type FeeSelection = { id: string; quantity: number };
export type FeeFields = { feeSelections?: FeeSelection[]; feeVersion?: string; feeAmountMinor?: string };
export type PaidFee = FeeSelection & { name: string; unitMinor: string; amountMinor: string };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const POSITIVE = /^[1-9][0-9]{0,11}$/;
const TOTAL = /^(0|[1-9][0-9]{0,18})$/;

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw Error("Invalid fee");
  return value as Record<string, unknown>;
}

function parseSelections(value: unknown): FeeSelection[] {
  if (!Array.isArray(value) || value.length > 20) throw Error("Invalid fee selection");
  const rows = value.map(item => {
    const row = object(item);
    if (typeof row.id !== "string" || !UUID.test(row.id) || typeof row.quantity !== "number" || !Number.isInteger(row.quantity) || row.quantity < 1 || row.quantity > 999) throw Error("Invalid fee selection");
    return { id: row.id, quantity: row.quantity };
  });
  if (new Set(rows.map(row => row.id)).size !== rows.length) throw Error("Duplicate fee");
  return rows;
}

export function parseFeeConfirmation(value: unknown): FeeConfirmation {
  const row = object(value);
  if (!isQuoteVersion(row.version) || !Array.isArray(row.choices) || row.choices.length > 20) throw Error("Invalid fee confirmation");
  const choices = row.choices.map(item => {
    const { id, name, priceMinor, required, repeatable, noPayment } = object(item);
    if (typeof id !== "string" || !UUID.test(id) || typeof name !== "string" || !name.trim() ||
      typeof priceMinor !== "string" || !POSITIVE.test(priceMinor) || typeof required !== "boolean" ||
      typeof repeatable !== "boolean" || typeof noPayment !== "boolean") throw Error("Invalid fee");
    return { id, name, priceMinor, required, repeatable, noPayment };
  });
  if (new Set(choices.map(row => row.id)).size !== choices.length) throw Error("Duplicate fee");
  return { choices, version: row.version };
}

export function feeQuantities(choices: readonly FeeChoice[], picked: Readonly<Record<string, number>>): Record<string, number> {
  return Object.fromEntries(choices.map(fee => {
    const quantity = Math.max(picked[fee.id] ?? 0, fee.required ? 1 : 0);
    return [fee.id, fee.repeatable ? quantity : Math.min(quantity, 1)];
  }));
}

export function postedFees(data: FormData): FeeFields | null {
  const input = data.get("feeSelections");
  if (input === null) return {};
  try {
    const selections = parseSelections(JSON.parse(String(input)));
    const version = data.get("feeVersion");
    const amount = data.get("feeAmountMinor");
    if (!version && !selections.length) return { feeSelections: [] };
    if (!isQuoteVersion(version) || typeof amount !== "string" || !TOTAL.test(amount)) return null;
    return { feeSelections: selections, feeVersion: version, feeAmountMinor: amount };
  } catch { return null; }
}

export function feeFields(fields: FeeFields): FeeFields {
  return { ...(fields.feeSelections === undefined ? {} : { feeSelections: fields.feeSelections }),
    ...(fields.feeVersion ? { feeVersion: fields.feeVersion, feeAmountMinor: fields.feeAmountMinor } : {}) };
}

export function parsePaidFees(value: unknown): PaidFee[] {
  const selections = parseSelections(value);
  return (value as unknown[]).map((item, index) => {
    const selection = selections[index]!;
    const { name, unitMinor, amountMinor } = object(item);
    if (typeof name !== "string" || !name.trim() || typeof unitMinor !== "string" || !POSITIVE.test(unitMinor) ||
      typeof amountMinor !== "string" || !TOTAL.test(amountMinor) || BigInt(unitMinor) * BigInt(selection.quantity) !== BigInt(amountMinor)) throw Error("Invalid paid fee");
    return { ...selection, name, unitMinor, amountMinor };
  });
}

export function feesTotal(fees: readonly PaidFee[] = []): bigint {
  return fees.reduce((sum, fee) => sum + BigInt(fee.amountMinor), BigInt(0));
}
