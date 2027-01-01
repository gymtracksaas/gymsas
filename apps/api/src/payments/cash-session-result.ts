import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { moneyMinor } from './validation.js';

export function nonnegativeMinor(value: unknown): string {
  return value === '0' ? '0' : moneyMinor(value);
}

type CashSessionBase = { id: string; siteId: string; openedAt: string; openingMinor: string };
export type CashSessionResult =
  | { state: 'empty'; openingMinor: string }
  | ({ state: 'open' } & CashSessionBase)
  | ({ state: 'counted' | 'closed'; countedMinor: string; expectedMinor: string; differenceMinor: string;
      countedAt: string; closedAt: string | null; note: string | null } & CashSessionBase);

function field(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');
  return value;
}
function nullable(row: Record<string, unknown>, key: string): string | null {
  return row[key] === null ? null : field(row, key);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function cashSessionResult(raw: unknown): CashSessionResult {
  if (!isRecord(raw)) throw new CustomerDomainError('INTERNAL_ERROR');
  const row = raw;
  if (row.state === 'denied') throw new CustomerDomainError('FORBIDDEN');
  if (row.state === 'conflict') throw new CustomerDomainError('BUSINESS_CONFLICT');
  const openingMinor = field(row, 'openingMinor');
  if (row.state === 'empty') return { state: 'empty', openingMinor };
  const common = { id: field(row, 'id'), siteId: field(row, 'siteId'), openedAt: field(row, 'openedAt'), openingMinor };
  if (row.state === 'open') return { state: 'open', ...common };
  if (row.state !== 'counted' && row.state !== 'closed') throw new CustomerDomainError('INTERNAL_ERROR');
  return {
    state: row.state, ...common,
    countedMinor: field(row, 'countedMinor'), expectedMinor: field(row, 'expectedMinor'),
    differenceMinor: field(row, 'differenceMinor'), countedAt: field(row, 'countedAt'),
    closedAt: nullable(row, 'closedAt'), note: nullable(row, 'note'),
  };
}

function object(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new CustomerDomainError('INTERNAL_ERROR');
  return value;
}
function list(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new CustomerDomainError('INTERNAL_ERROR');
  return value;
}
function bool(row: Record<string, unknown>, key: string): boolean {
  const value = row[key];
  if (typeof value !== 'boolean') throw new CustomerDomainError('INTERNAL_ERROR');
  return value;
}
export function cashSessionDetails(raw: unknown) {
  const row = object(raw);
  const session = cashSessionResult(raw);
  return {
    ...session,
    people: list(row.people).map(value => {
      const person = object(value);
      return { id: field(person, 'id'), name: field(person, 'name'), collects: bool(person, 'collects') };
    }),
    adjustments: list(row.adjustments).map(value => {
      const a = object(value);
      return { id: field(a, 'id'), kind: field(a, 'kind'), amountMinor: field(a, 'amountMinor'), reason: field(a, 'reason'),
        relatedId: nullable(a, 'relatedId'), occurredAt: field(a, 'occurredAt'), giver: field(a, 'giver'), recorder: field(a, 'recorder'), isGiver: bool(a, 'isGiver'), sessionId: field(a, 'sessionId'), canCancel: bool(a, 'canCancel'), contested: bool(a, 'contested') };
    }),
    movements: list(row.movements).map(value => {
      const a=object(value);
      return { id:field(a,'id'),sessionId:field(a,'sessionId'),kind:field(a,'kind'),amountMinor:field(a,'amountMinor'),occurredAt:field(a,'occurredAt'),person:field(a,'person') };
    }).filter(movement => session.state !== 'open' || movement.sessionId !== session.id),
    ownerSessions: list(row.ownerSessions).map(value => ({ ...cashSessionResult(value), person: field(object(value), 'person'), canCancelOpening:bool(object(value),'canCancelOpening') })),
    returns: list(row.returns).map(value => {
      const a = object(value);
      return { id: field(a, 'id'), memberName: field(a, 'memberName'), memberCode: field(a, 'memberCode'),
        amountMinor: field(a, 'amountMinor'), authorizedAt: field(a, 'authorizedAt'), state: field(a, 'state'), own: bool(a, 'own'),
        ...(typeof a.paymentId === 'string' ? { paymentId: a.paymentId, person: nullable(a, 'person'), siteId: field(a, 'siteId'), authorizedBy:field(a,'authorizedBy'), endedAt:nullable(a,'endedAt') } : {}) };
    }),
  };
}

export function cashSessionCommandResult(raw: unknown) {
  const row = object(raw);
  if (row.state === 'denied') throw new CustomerDomainError('FORBIDDEN');
  if (row.state === 'conflict') throw new CustomerDomainError('BUSINESS_CONFLICT');
  if (row.state === 'insufficient' || row.state === 'needs_opening') return { state: row.state };
  if (row.state === 'pending' || row.state === 'confirmed' || row.state === 'revoked' || row.state === 'invalidated' || row.state === 'saved') {
    return { state: row.state, id: field(row, 'id') };
  }
  throw new CustomerDomainError('INTERNAL_ERROR');
}
