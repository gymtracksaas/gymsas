import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { normalizePhone } from '../customer-domain/validation/phone.js';
import { email as validateEmail } from '../customer-domain/validation/scalars.js';
import type { ImportTargetField } from './column-matcher.js';
import { normalizeImportDate, type ImportCellError, type ImportCellErrorCode } from './row-normalizer.js';

const memberImportDraftStatuses = ['draft', 'importing', 'imported', 'cancelled', 'expired'] as const;
export type MemberImportDraftStatus = (typeof memberImportDraftStatuses)[number];

const memberImportRowStates = ['ready', 'duplicate', 'error', 'skipped'] as const;
export type MemberImportRowState = (typeof memberImportRowStates)[number];

const memberImportRefusalReasons = ['DUPLICATE_MEMBER', 'DUPLICATE_ROW', 'INVALID_ROW'] as const;
export type MemberImportRefusalReason = (typeof memberImportRefusalReasons)[number];

export type ImportDraftRowErrorCode = ImportCellErrorCode | 'NAME_REQUIRED' | 'PLAN_NAME_TOO_LONG' | 'PLAN_REQUIRED';
export type ImportDraftRowError = {
  field: ImportTargetField;
  code: ImportDraftRowErrorCode;
};

export type ImportDraftMemberMatch = {
  kind: 'member';
  id: string;
  memberCode: string;
  fullName: string;
  firstName: string;
  lastName: string;
  siteId: string;
  siteName: string;
  samePhone: boolean;
  sameName: boolean;
  archived: boolean;
  membershipEndDate: string | null;
};

export type ImportDraftRowMatch = {
  kind: 'row';
  rowNumber: number;
  fullName: string | null;
  phone: string | null;
  samePhone: boolean;
  sameName: boolean;
};

export type ImportDraftDuplicateMatch = ImportDraftMemberMatch | ImportDraftRowMatch;

export type ImportDraftRow = {
  rowNumber: number;
  fullName: string | null;
  phone: string | null;
  unreadablePhone: string | null;
  email: string | null;
  unreadableEmail: string | null;
  planName: string | null;
  endDate: string | null;
  unreadableEndDate: string | null;
  state: MemberImportRowState;
  errorCodes: ImportDraftRowError[];
  duplicateMatches: ImportDraftDuplicateMatch[];
  selected: boolean;
  wasCorrected: boolean;
};

export type ImportDraftCounts = {
  total: number;
  ready: number;
  duplicate: number;
  error: number;
  skipped: number;
  corrected: number;
  selected: number;
};

export type ImportDraftFreePlaces = {
  memberLimit: number | null;
  membersUsed: number;
  freePlaces: number | null;
};

export type ImportDraftSummary = {
  id: string;
  siteId: string;
  siteName: string;
  status: MemberImportDraftStatus;
  totalRows: number;
  counts: ImportDraftCounts;
  savedOnPurpose: boolean;
  prepared: boolean;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
};

export type ImportDraftList = {
  items: ImportDraftSummary[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
};

export type ImportDraftPage = {
  items: ImportDraftRow[];
  page: number;
  pageSize: number;
  totalFiltered: number;
  totalPages: number;
  hasMore: boolean;
};

export type ImportDraftDetail = ImportDraftSummary & {
  freePlaces: ImportDraftFreePlaces;
  selectedRowNumbers: number[];
  rows: ImportDraftPage;
};

export type ImportDraftCreated = ImportDraftSummary & {
  freePlaces: ImportDraftFreePlaces;
  allReadySelected: boolean;
};

export type ImportDraftRowPatch = {
  fullName?: string | null;
  phone?: string | null;
  email?: string | null;
  planName?: string | null;
  endDate?: string | null;
  skipped?: boolean;
};

export type ImportDraftRowPatchResult = {
  row: ImportDraftRow;
  affected: ImportDraftRow[];
  counts: ImportDraftCounts;
  freePlaces: ImportDraftFreePlaces;
  newlyReadyUnselected: number[];
};

export type ImportDraftSelectionResult = {
  counts: ImportDraftCounts;
  freePlaces: ImportDraftFreePlaces;
  selectedRowNumbers: number[];
};

export type ImportDraftCancelResult = {
  draftId: string;
  counts: ImportDraftCounts;
};

export type MemberImportResultStatus = 'importing' | 'imported';
export type MemberImportBlockedReason = 'ORGANIZATION_NOT_ACTIVE' | 'MEMBER_LIMIT_REACHED' | 'IMPORT_EXPIRED';
export type MemberImportResultCounts = {
  imported: number;
  refused: number;
  skipped: number;
  waiting: number;
};

export type MemberImportUndoState = 'none' | 'available' | 'started' | 'done';
export type MemberImportUndo = {
  state: MemberImportUndoState;
  availableUntil: string | null;
  removed: number;
  kept: number;
};
export type MemberImportUndoReason = 'payment' | 'archive' | 'move' | 'message' | 'group' | 'edit';
export type MemberImportUndoMember = {
  memberCode: number;
  fullName: string;
  savedAt: string;
  reason: MemberImportUndoReason | null;
};
export type MemberImportUndoPreview = {
  state: 'available' | 'started' | 'done';
  removable: number;
  kept: number;
  keptByReason: Record<MemberImportUndoReason, number>;
  members: MemberImportUndoMember[];
  hasMore: boolean;
};

export type MemberImportResult = {
  undo: MemberImportUndo;
  draftId: string;
  siteId: string;
  siteName: string;
  status: MemberImportResultStatus;
  running: boolean;
  canContinue: boolean;
  blockedReason: MemberImportBlockedReason | null;
  confirmedAt: string;
  expiresAt: string;
  expired: boolean;
  previewCounts: ImportDraftCounts;
  counts: MemberImportResultCounts;
  freePlaces: ImportDraftFreePlaces;
  refusedCsvAvailable: boolean;
};

const TARGET_FIELDS = new Set<string>([
  'fullName',
  'firstName',
  'lastName',
  'phone',
  'email',
  'planName',
  'endDate',
]);

function isTargetField(value: unknown): value is ImportTargetField {
  return typeof value === 'string' && TARGET_FIELDS.has(value);
}

export function parseDraftMapping(raw: unknown, headersLength: number): Array<ImportTargetField | null> | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  let values: unknown;
  if (typeof raw !== 'string') invalidRequest();
  const trimmed = raw.trim();
  if (trimmed.startsWith('[')) {
    try {
      values = JSON.parse(trimmed) as unknown;
    } catch {
      invalidRequest();
    }
  } else {
    values = trimmed === '' ? [] : trimmed.split(',');
  }
  if (!Array.isArray(values) || values.length !== headersLength) invalidRequest();
  const mapping: Array<ImportTargetField | null> = values.map((entry) => {
    if (entry === null || entry === '' || entry === '-') return null;
    if (!isTargetField(entry)) invalidRequest();
    return entry;
  });
  const used = mapping.filter((entry): entry is ImportTargetField => entry !== null);
  if (new Set(used).size !== used.length) invalidRequest();
  return mapping;
}

export function assertNameMapping(mapping: ReadonlyArray<ImportTargetField | null>): void {
  const has = (field: ImportTargetField) => mapping.includes(field);
  if (!has('fullName') && !(has('firstName') && has('lastName'))) invalidRequest();
}

export function parseDraftRowFilter(raw: unknown): MemberImportRowState | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string') invalidRequest();
  const state = memberImportRowStates.find((known) => known === raw);
  if (!state) invalidRequest();
  return state;
}

function positiveInteger(raw: unknown, fallback: number, max: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) invalidRequest();
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) invalidRequest();
  return value;
}

export function parseDraftPageQuery(
  rawPage: unknown,
  rawPageSize: unknown,
  defaultPageSize = 25,
  maxPageSize = 100,
): { page: number; pageSize: number } {
  return {
    page: positiveInteger(rawPage, 1, 100_000),
    pageSize: positiveInteger(rawPageSize, defaultPageSize, maxPageSize),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function bodyRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) invalidRequest();
  return value;
}

const PATCH_KEYS = new Set(['fullName', 'phone', 'email', 'planName', 'endDate', 'skipped']);

function nullableTrimmed(raw: unknown, max: number): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'string') invalidRequest();
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > max) invalidRequest();
  return trimmed;
}

export function parseDraftRowPatch(body: unknown): ImportDraftRowPatch {
  const input = bodyRecord(body);
  const keys = Object.keys(input);
  if (keys.length === 0) invalidRequest();
  for (const key of keys) {
    if (!PATCH_KEYS.has(key)) invalidRequest();
  }
  if (Object.hasOwn(input, 'skipped')) {
    if (typeof input.skipped !== 'boolean' || keys.length > 1) invalidRequest();
    return { skipped: input.skipped };
  }
  const patch: ImportDraftRowPatch = {};
  if (Object.hasOwn(input, 'fullName')) {
    patch.fullName = nullableTrimmed(input.fullName, 200);
  }
  if (Object.hasOwn(input, 'phone')) {
    if (input.phone === null || input.phone === undefined || input.phone === '') {
      patch.phone = null;
    } else {
      if (typeof input.phone !== 'string') throw new CustomerDomainError('INVALID_MEMBER_PHONE');
      const normalized = normalizePhone(input.phone);
      if (normalized === null) throw new CustomerDomainError('INVALID_MEMBER_PHONE');
      patch.phone = normalized;
    }
  }
  if (Object.hasOwn(input, 'email')) {
    if (input.email === null || input.email === undefined || input.email === '') {
      patch.email = null;
    } else {
      patch.email = validateEmail(input.email);
    }
  }
  if (Object.hasOwn(input, 'planName')) {
    patch.planName = nullableTrimmed(input.planName, 150);
  }
  if (Object.hasOwn(input, 'endDate')) {
    if (input.endDate === null || input.endDate === undefined || input.endDate === '') {
      patch.endDate = null;
    } else {
      if (typeof input.endDate !== 'string') invalidRequest();
      const parsed = normalizeImportDate(input.endDate);
      if (!parsed) invalidRequest();
      patch.endDate = parsed;
    }
  }
  return patch;
}

export type ImportDraftSelectionInput =
  | { kind: 'rows'; selectedRowNumbers: number[] }
  | { kind: 'selectFirstReady' };

export function parseSelectionBody(body: unknown): ImportDraftSelectionInput {
  const input = bodyRecord(body);
  const keys = Object.keys(input);
  if (keys.length === 1 && keys[0] === 'action') {
    if (input.action === 'selectFirstReady') return { kind: 'selectFirstReady' };
    invalidRequest();
  }
  if (keys.some((key) => key !== 'selectedRowNumbers')) invalidRequest();
  const value = input.selectedRowNumbers;
  if (!Array.isArray(value) || value.length > 2000) invalidRequest();
  const rows = value.map((entry: unknown) => {
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 2 || entry > 100_000) invalidRequest();
    return entry;
  });
  if (new Set(rows).size !== rows.length) invalidRequest();
  return { kind: 'rows', selectedRowNumbers: rows };
}

export function mergeCellErrors(
  cellErrors: readonly ImportCellError[],
  values: {
    fullName: string | null;
    planName: string | null;
  },
): ImportDraftRowError[] {
  const merged: ImportDraftRowError[] = cellErrors.map((error) => ({ field: error.field, code: error.code }));
  if (!values.fullName || values.fullName.trim().length === 0) {
    merged.push({ field: 'fullName', code: 'NAME_REQUIRED' });
  }
  if (values.planName && values.planName.length > 150 && !merged.some((error) => error.code === 'PLAN_NAME_TOO_LONG')) {
    merged.push({ field: 'planName', code: 'PLAN_NAME_TOO_LONG' });
  }
  return merged;
}

export function boundedRowValues(values: {
  fullName: string | null;
  planName: string | null;
}): { fullName: string | null; planName: string | null } {
  return {
    fullName: values.fullName === null ? null : values.fullName.slice(0, 201),
    planName: values.planName === null ? null : values.planName.slice(0, 151),
  };
}
