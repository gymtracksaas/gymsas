import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { date, trimmedText, uuid } from '../customer-domain/validation/scalars.js';

const MAX_CLOSURE_DAYS = 366;
const MAX_EXTENSION_CHUNK = 200;

export type ClosureDates = {
  siteId: string;
  startsOn: string;
  endsOn: string;
};

export type ClosurePreviewInput = ClosureDates;

export type ClosureCreateInput = ClosureDates & { reason: string };

export type ClosureExtendInput = { membershipIds?: string[] };

export type ClosureUndoInput = Record<string, never>;

function dates(body: Record<string, unknown>): ClosureDates {
  const siteId = uuid(body.siteId);
  const startsOn = date(body.startsOn);
  const endsOn = date(body.endsOn);
  if (endsOn < startsOn) invalidRequest();
  const span = (Date.parse(`${endsOn}T00:00:00.000Z`) - Date.parse(`${startsOn}T00:00:00.000Z`)) / 86_400_000;
  if (!Number.isSafeInteger(span) || span > MAX_CLOSURE_DAYS) invalidRequest();
  return { siteId, startsOn, endsOn };
}

export function closurePreviewInput(value: unknown): ClosurePreviewInput {
  const body = bodyRecord(value, ['siteId', 'startsOn', 'endsOn']);
  required(body, ['siteId', 'startsOn', 'endsOn']);
  return dates(body);
}

export function closureCreateInput(value: unknown): ClosureCreateInput {
  const body = bodyRecord(value, ['siteId', 'startsOn', 'endsOn', 'reason']);
  required(body, ['siteId', 'startsOn', 'endsOn', 'reason']);
  return { ...dates(body), reason: trimmedText(body.reason, 500) };
}

export function closureExtendInput(value: unknown): ClosureExtendInput {
  const body = bodyRecord(value, ['membershipIds']);
  if (!Object.hasOwn(body, 'membershipIds')) return {};
  const raw = body.membershipIds;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_EXTENSION_CHUNK) invalidRequest();
  const membershipIds = [...new Set(raw.map((entry) => uuid(entry)))];
  return { membershipIds };
}

export function closureUndoInput(value: unknown): ClosureUndoInput {
  bodyRecord(value, []);
  return {};
}
