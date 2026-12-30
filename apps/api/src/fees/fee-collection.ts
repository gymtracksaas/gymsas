import { sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { payloadHash } from '../payments/idempotency.js';
import { quoteVersion } from '../payments/validation.js';

export type FeeCandidate = { id: string; name: string; priceMinor: string; required: boolean; repeatable: boolean; paid: boolean; cancelled: boolean };
export type FeeDecision = { first: boolean; candidates: FeeCandidate[] };
type FeeMode = 'membership' | 'debt' | 'standalone';
export type FeeChoice = { id: string; name: string; priceMinor: string; required: boolean; repeatable: boolean; noPayment: boolean };
export type FeeSelection = { id: string; quantity: number };
export type FeeFields = { feeSelections?: FeeSelection[]; feeVersion?: string; feeAmountMinor?: string };
export type PaidFee = FeeSelection & { name: string; unitMinor: string; amountMinor: string };
export type FeeConfirmation = { choices: FeeChoice[]; version: string };

export function feeDecisionColumn(organizationId: string | SQLWrapper, siteId: string | SQLWrapper, memberId: string | SQLWrapper | null): SQL<FeeDecision | null> {
  return sql<FeeDecision | null>`private.fee_candidates(${organizationId}::uuid,${siteId}::uuid,${memberId}::uuid,NULL::uuid)`;
}

export function feeChoices(candidates: readonly FeeCandidate[], first: boolean, mode: FeeMode): FeeChoice[] {
  return candidates.filter(fee => fee.repeatable || !fee.paid).map(fee => ({
    id: fee.id, name: fee.name, priceMinor: fee.priceMinor, repeatable: fee.repeatable,
    required: fee.required && mode === 'membership' && (first || (!fee.repeatable && fee.cancelled)),
    noPayment: !first && !fee.paid,
  }));
}

export function feeConfirmation(choices: FeeChoice[], binding: object): FeeConfirmation {
  return { choices, version: payloadHash({ choices, binding }) };
}

export function parseFeeSelection(body: Record<string, unknown>): FeeFields {
  const { feeSelections, feeAmountMinor } = body;
  const feeVersion = quoteVersion(body.feeVersion);
  if (feeSelections === undefined) {
    if (feeVersion !== undefined || feeAmountMinor !== undefined) invalidRequest();
    return {};
  }
  if (!Array.isArray(feeSelections) || feeSelections.length > 20) invalidRequest();
  const selections = feeSelections.map(value => {
    const row = bodyRecord(value, ['id', 'quantity']);
    if (typeof row.quantity !== 'number' || !Number.isInteger(row.quantity) || row.quantity < 1 || row.quantity > 999) invalidRequest();
    return { id: uuid(row.id), quantity: row.quantity };
  }).sort((a, b) => a.id.localeCompare(b.id));
  if (new Set(selections.map(row => row.id)).size !== selections.length) invalidRequest();
  if (feeVersion === undefined) {
    if (selections.length || feeAmountMinor !== undefined) invalidRequest();
    return { feeSelections: selections };
  }
  if (typeof feeAmountMinor !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(feeAmountMinor) || BigInt(feeAmountMinor) > 9223372036854775807n) invalidRequest();
  return { feeSelections: selections, feeVersion, feeAmountMinor };
}

export function selectFees(confirmation: FeeConfirmation, asked: FeeFields): { changed: FeeConfirmation } | { lines: PaidFee[]; totalMinor: string } {
  const { choices, version } = confirmation;
  const selections = asked.feeSelections;
  if (!selections && !choices.some(fee => fee.required)) return { lines: [], totalMinor: '0' };
  if (!choices.length && !selections?.length) return { lines: [], totalMinor: '0' };
  if (asked.feeVersion !== version || !selections) return { changed: confirmation };
  const byId = new Map(selections.map(fee => [fee.id, fee.quantity]));
  if (choices.some(choice => choice.required && !byId.has(choice.id))) return { changed: confirmation };
  const lines: PaidFee[] = [];
  for (const choice of choices) {
    const quantity = byId.get(choice.id);
    if (quantity === undefined) continue;
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > (choice.repeatable ? 999 : 1)) return { changed: confirmation };
    lines.push({ id: choice.id, name: choice.name, quantity, unitMinor: choice.priceMinor, amountMinor: (BigInt(choice.priceMinor) * BigInt(quantity)).toString() });
    byId.delete(choice.id);
  }
  const totalMinor = lines.reduce((sum, line) => sum + BigInt(line.amountMinor), 0n).toString();
  return byId.size || asked.feeAmountMinor !== totalMinor ? { changed: confirmation } : { lines, totalMinor };
}

export function hasSelectedFees(fields: object | undefined): boolean {
  return Boolean(fields && 'feeSelections' in fields && Array.isArray(fields.feeSelections) && fields.feeSelections.length);
}

export function decideFees(decision: FeeDecision | null | undefined, mode: FeeMode, binding: object, asked: FeeFields) {
  return selectFees(feeConfirmation(feeChoices(decision?.candidates ?? [], decision?.first === true, mode), binding), asked);
}
