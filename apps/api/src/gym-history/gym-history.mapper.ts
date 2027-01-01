import type { HistoryCategory } from '../admin-provisioning/admin-audit.service.js';
import type { HistoryChange } from '../admin-provisioning/history-changes.js';
import { UUID_PATTERN } from '../customer-domain/validation/scalars.js';
import {
  messageTextLanguages,
  messageTextMessages,
} from '../database/schema/organization-message-texts.schema.js';

const personalFields = ['fullName', 'firstName', 'lastName', 'phone', 'email'] as const;

const changeFields = [
  ...personalFields,
  'status',
  'planName',
  'startDate',
  'endDate',
  'name',
  'description',
  'durationMonths',
  'price',
  'currency',
  'isActive',
  'roleName',
  'timezone',
  'cashPinRequired',
  'audience',
  'offerPrice',
  'amountOff',
  'percentOff',
  'startsOn',
  'endsOn',
  'offerPlans',
  'insuranceEnabled',
  'insuranceKind',
  'insurancePriceMinor',
  'insuranceRequired',
  'feeName',
  'feePriceMinor',
  'feeRequired',
  'feeRepeatable',
  'feeActive',
] as const;

const targetTypes = [
  'member',
  'membership',
  'payment',
  'membership_plan',
  'offer',
  'fee',
  'staff_membership',
  'staff_role',
  'site',
  'cash_settings',
  'cash_session',
  'message_texts',
  'organization',
  'member_import',
] as const;
type HistoryTargetType = (typeof targetTypes)[number];

const namedByMetadata: readonly HistoryTargetType[] = ['membership_plan', 'offer', 'fee', 'staff_role', 'site', 'organization'];

const MINOR_AMOUNT = /^(0|[1-9][0-9]{0,18})$/;
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/;

type PersonalField = (typeof personalFields)[number];

export type HistoryRow = {
  id: string;
  action: string;
  category: HistoryCategory;
  createdAt: string;
  siteId: string | null;
  actorAuthUserId: string | null;
  actorName: string | null;
  actorKnown: boolean;
  resourceType: string | null;
  resourceId: string | null;
  metadata: unknown;
  personal: unknown;
  memberId: string | null;
  memberCode: number | null;
  liveMemberCode: number | null;
  memberName: string | null;
  memberAvailable: boolean;
  targetName: string | null;
};

export type HistoryPerson = { authUserId: string; name: string | null };

type HistoryEntry = {
  id: string;
  action: string;
  category: HistoryCategory;
  createdAt: string;
  siteId: string | null;
  actor: HistoryPerson | null;
  member: { id: string; code: string | null; name: string | null; available: boolean } | null;
  target: { type: HistoryTargetType; id: string; name: string | null };
  membershipId: string | null;
  amountMinor: string | null;
  reason: string | null;
  changes: Array<{ field: (typeof changeFields)[number] } & HistoryChange>;
  erasedFields: string[];
  permissions: { added: string[]; removed: string[] } | null;
  sites: { addedIds: string[]; removedIds: string[] } | null;
  duplicateCodes: string[];
  membershipTerms: { planName: string; priceMinor: string; startDate: string; endDate: string } | null;
  messageText: {
    message: (typeof messageTextMessages)[number];
    language: (typeof messageTextLanguages)[number];
  } | null;
  importSummary: {
    totalRows: number;
    readyRows: number;
    duplicateRows: number;
    errorRows: number;
    skippedRows: number;
    correctedRows: number;
  } | null;
  importResult: {
    imported: number;
    refused: number;
    skipped: number;
    waiting: number;
  } | null;
  importUndo: {
    removed: number;
    kept: number;
  } | null;
  coverageBatch: {
    planName: string;
    endDate: string;
    count: number;
  } | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function recordOf(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function matching(value: unknown, pattern: RegExp): string | null {
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

function textsOf(value: unknown): string[] | null {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : null;
}

function idsOf(value: unknown): string[] {
  return (textsOf(value) ?? []).filter((entry) => UUID_PATTERN.test(entry));
}

function changeOf(value: unknown): HistoryChange | null {
  const { from, to } = recordOf(value);
  const validSide = (side: unknown) => side === null || typeof side === 'string';
  if (!validSide(from) || !validSide(to)) return null;
  return { from: textOf(from), to: textOf(to) };
}

function roleChange(metadata: Record<string, unknown>): HistoryChange | null {
  const from = textOf(metadata.fromRoleName);
  const to = textOf(metadata.toRoleName);
  return from === to ? null : { from, to };
}

function isPersonal(field: string): field is PersonalField {
  return personalFields.some((personal) => personal === field);
}

function entryChanges(metadata: Record<string, unknown>, personal: Record<string, unknown>) {
  const recorded = recordOf(metadata.changes);
  return changeFields.flatMap((field) => {
    const change = field === 'roleName'
      ? roleChange(metadata)
      : changeOf(isPersonal(field) ? personal[field] : recorded[field]);
    return change ? [{ field, ...change }] : [];
  });
}

function erasedFields(metadata: Record<string, unknown>, personal: Record<string, unknown>): string[] {
  return (textsOf(metadata.fields) ?? []).filter((field) => {
    if (field === 'reason') return textOf(personal.reason) === null;
    return isPersonal(field) && changeOf(personal[field]) === null;
  });
}

function permissionChange(row: HistoryRow, metadata: Record<string, unknown>) {
  if (row.category !== 'role') return null;
  const permissions = textsOf(metadata.permissions);
  if (!permissions) return null;
  if (row.action === 'staff_role.created') return { added: permissions, removed: [] };
  const previous = textsOf(metadata.previousPermissions);
  if (!previous) return null;
  return {
    added: permissions.filter((key) => !previous.includes(key)),
    removed: previous.filter((key) => !permissions.includes(key)),
  };
}

function siteChange(metadata: Record<string, unknown>) {
  if (!Array.isArray(metadata.addedSiteIds) && !Array.isArray(metadata.removedSiteIds)) return null;
  return { addedIds: idsOf(metadata.addedSiteIds), removedIds: idsOf(metadata.removedSiteIds) };
}

function duplicateCodes(metadata: Record<string, unknown>): string[] {
  return (textsOf(metadata.duplicateCodes) ?? []).filter((code) => /^[1-9][0-9]{2,9}$/.test(code)).slice(0, 5);
}

function membershipTerms(type: HistoryTargetType, metadata: Record<string, unknown>): HistoryEntry['membershipTerms'] {
  if (type !== 'membership') return null;
  const planName = textOf(metadata.planName);
  const priceMinor = matching(metadata.priceMinor, MINOR_AMOUNT);
  const startDate = matching(metadata.startDate, CALENDAR_DATE);
  const endDate = matching(metadata.endDate, CALENDAR_DATE);
  return planName && priceMinor && startDate && endDate ? { planName, priceMinor, startDate, endDate } : null;
}

function messageText(type: HistoryTargetType, metadata: Record<string, unknown>): HistoryEntry['messageText'] {
  if (type !== 'message_texts') return null;
  const message = messageTextMessages.find((known) => known === metadata.message);
  const language = messageTextLanguages.find((known) => known === metadata.language);
  return message && language ? { message, language } : null;
}

function importCount(metadata: Record<string, unknown>, field: string): number | null {
  const value = metadata[field];
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100_000 ? value : null;
}

function importSummary(type: HistoryTargetType, metadata: Record<string, unknown>): HistoryEntry['importSummary'] {
  if (type !== 'member_import') return null;
  const totalRows = importCount(metadata, 'totalRows');
  const readyRows = importCount(metadata, 'readyRows');
  const duplicateRows = importCount(metadata, 'duplicateRows');
  const errorRows = importCount(metadata, 'errorRows');
  const skippedRows = importCount(metadata, 'skippedRows');
  const correctedRows = importCount(metadata, 'correctedRows');
  if (totalRows === null || readyRows === null || duplicateRows === null
    || errorRows === null || skippedRows === null || correctedRows === null) return null;
  return { totalRows, readyRows, duplicateRows, errorRows, skippedRows, correctedRows };
}

function importResult(type: HistoryTargetType, metadata: Record<string, unknown>): HistoryEntry['importResult'] {
  if (type !== 'member_import') return null;
  const imported = importCount(metadata, 'imported');
  const refused = importCount(metadata, 'refused');
  const skipped = importCount(metadata, 'skipped');
  const waiting = importCount(metadata, 'waiting');
  if (imported === null || refused === null || skipped === null || waiting === null) return null;
  return { imported, refused, skipped, waiting };
}

function importUndo(type: HistoryTargetType, metadata: Record<string, unknown>): HistoryEntry['importUndo'] {
  if (type !== 'member_import') return null;
  const removed = importCount(metadata, 'removed');
  const kept = importCount(metadata, 'kept');
  if (removed === null || kept === null) return null;
  return { removed, kept };
}

function coverageBatch(action: string, metadata: Record<string, unknown>): HistoryEntry['coverageBatch'] {
  if (action !== 'membership.coverage_assigned') return null;
  const planName = textOf(metadata.planName);
  const endDate = matching(metadata.endDate, CALENDAR_DATE);
  const rawCount = metadata.count;
  const count = typeof rawCount === 'number' && Number.isInteger(rawCount) && rawCount >= 1 && rawCount <= 500
    ? rawCount
    : null;
  if (!planName || !endDate || count === null) return null;
  return { planName, endDate, count };
}

function entryMember(row: HistoryRow): HistoryEntry['member'] {
  if (row.memberId === null) return null;
  return {
    id: row.memberId,
    code: (row.memberCode ?? row.liveMemberCode)?.toString() ?? null,
    name: row.memberName,
    available: row.memberAvailable,
  };
}

export function historyEntry(row: HistoryRow): HistoryEntry | null {
  const type = targetTypes.find((known) => known === row.resourceType);
  if (!type || row.resourceId === null) return null;
  const metadata = recordOf(row.metadata);
  const personal = recordOf(row.personal);
  return {
    id: row.id,
    action: row.action,
    category: row.category,
    createdAt: row.createdAt,
    siteId: row.siteId,
    actor: row.actorAuthUserId === null ? null : { authUserId: row.actorAuthUserId, name: row.actorName },
    member: entryMember(row),
    target: {
      type,
      id: row.resourceId,
      name: row.targetName ?? (namedByMetadata.includes(type) ? textOf(metadata.name) : null),
    },
    membershipId: matching(metadata.membershipId, UUID_PATTERN) ?? (type === 'membership' ? row.resourceId : null),
    amountMinor: matching(metadata.amountMinor, MINOR_AMOUNT),
    reason: textOf(personal.reason),
    changes: entryChanges(metadata, personal),
    erasedFields: erasedFields(metadata, personal),
    permissions: permissionChange(row, metadata),
    sites: siteChange(metadata),
    duplicateCodes: duplicateCodes(metadata),
    membershipTerms: membershipTerms(type, metadata),
    messageText: messageText(type, metadata),
    importSummary: importSummary(type, metadata),
    importResult: importResult(type, metadata),
    importUndo: importUndo(type, metadata),
    coverageBatch: coverageBatch(row.action, metadata),
  };
}
