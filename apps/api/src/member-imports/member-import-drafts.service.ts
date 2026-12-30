import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { and, eq, sql, type SQL } from 'drizzle-orm';
import type { Request } from 'express';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { acquireOrganizationMutex } from '../admin-provisioning/organization-write-lock.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { resolveScope, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { sites } from '../database/schema/sites.schema.js';
import { addStaffNotification } from '../notifications/notification-items.js';
import { suggestColumnMapping, type ImportTargetField } from './column-matcher.js';
import {
  assertNameMapping,
  boundedRowValues,
  mergeCellErrors,
  parseDraftMapping,
  parseDraftPageQuery,
  parseDraftRowFilter,
  parseDraftRowPatch,
  parseSelectionBody,
  type ImportDraftCancelResult,
  type ImportDraftCounts,
  type ImportDraftCreated,
  type ImportDraftDetail,
  type ImportDraftDuplicateMatch,
  type ImportDraftFreePlaces,
  type ImportDraftList,
  type ImportDraftPage,
  type ImportDraftRow,
  type ImportDraftRowError,
  type ImportDraftRowPatchResult,
  type ImportDraftSelectionResult,
  type ImportDraftSummary,
  type MemberImportBlockedReason,
  type MemberImportResult,
  type MemberImportResultCounts,
  type MemberImportDraftStatus,
  type MemberImportRowState,
  type MemberImportUndoMember,
  type MemberImportUndoPreview,
  type MemberImportUndoReason,
  type MemberImportUndoState,
} from './draft-contracts.js';
import { claimDraftForImport, type DraftClaimOutcome } from './draft-transitions.js';
import { readImportUpload } from './import-file.js';
import { readSpreadsheet } from './reader/spreadsheet-reader.js';
import { refusedRowsCsvChunks, type RefusedImportRow } from './refused-csv.js';
import { normalizeDraftRow } from './row-normalizer.js';

type FailureCode =
  | 'NOT_FOUND'
  | 'IMPORT_DRAFT_EXPIRED'
  | 'IMPORT_DRAFT_CANCELLED'
  | 'IMPORT_DRAFT_NOT_EDITABLE'
  | 'IMPORT_SELECTION_EMPTY';

type TransactionOutcome<T> = T | { failure: FailureCode };

type ImportRunStart =
  | { failure: FailureCode }
  | { kind: 'existing'; result: MemberImportResult }
  | { kind: 'started'; token: string };

type ImportGroupOutcome =
  | { kind: 'processed'; waitingCount: number }
  | { kind: 'no_waiting' }
  | { kind: 'stopped'; result: MemberImportResult };

type UndoGroupResult = {
  state: 'denied' | 'not_found' | 'inactive' | 'running' | 'expired' | 'done' | 'continue';
  removed?: number;
  kept?: number;
  finished?: boolean;
  lastCode?: number;
};

type UndoOutcome =
  | { kind: 'continue'; after: number }
  | { kind: 'result'; result: MemberImportResult };

type TransitionDraft = {
  id: string;
  siteId: string;
  status: MemberImportDraftStatus;
  draftExpired: boolean;
  expired: boolean;
  leaseActive: boolean;
  confirmedAt: string | null;
};

type ResultDraftRow = {
  id: string;
  siteId: string;
  siteName: string;
  status: MemberImportDraftStatus;
  undoState: MemberImportUndoState;
  undoDeadline: string | null;
  undoRemoved: number;
  undoKept: number;
  confirmedAt: string;
  expiresAt: string;
  expired: boolean;
  running: boolean;
  previewCounts: unknown;
  importedCount: number;
  refusedCount: number;
  skippedCount: number;
  waitingCount: number;
  refusedCsvAvailable: boolean;
};

type ResultSnapshot = {
  draft: ResultDraftRow;
  freePlaces: ImportDraftFreePlaces;
};

export type MemberImportRefusedCsv = {
  chunks: Generator<string>;
  filename: string;
  contentType: string;
};

type DraftRecord = {
  id: string;
  siteId: string;
  siteName: string;
  status: MemberImportDraftStatus;
  totalRows: number;
  savedOnPurpose: boolean;
  expiresAt: string;
  createdAt: string;
  updatedAt: string;
  expired: boolean;
};

type CountsRow = {
  total: number;
  ready: number;
  duplicate: number;
  error: number;
  skipped: number;
  corrected: number;
  selected: number;
};

type FreePlacesRow = {
  memberLimit: number | null;
  membersUsed: number;
};

type RowRecord = {
  id?: string;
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
  errorCodes: unknown;
  duplicateMatches: unknown;
  selected: boolean;
  wasCorrected: boolean;
  nameKey?: string | null;
};

const ISO_UTC = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
const SMALL_REFRESH_ROWS = 50;
const SELECTION_LIMIT_CODE = 'IMPORT_SELECTION_LIMIT_REACHED' as const;
const LIST_MAX_PAGE_SIZE = 50;

function parseOptionalSheet(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || raw.length > 120) invalidRequest();
  return raw;
}

function parseRowNumber(raw: unknown): number {
  if (typeof raw !== 'string' || !/^[0-9]+$/.test(raw)) invalidRequest();
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 2 || value > 100_000) invalidRequest();
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

const UNDO_REASONS: readonly MemberImportUndoReason[] = [
  'payment', 'archive', 'move', 'message', 'group', 'edit',
];
const UNDO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function parseUndoGroup(raw: unknown): 'kept' | 'removable' {
  if (raw === undefined || raw === null || raw === '') return 'kept';
  if (raw === 'kept' || raw === 'removable') return raw;
  invalidRequest();
}

function parseUndoAfter(raw: unknown): number {
  if (raw === undefined || raw === null || raw === '') return 0;
  if (typeof raw !== 'string' || !/^(0|[1-9]\d{0,9})$/.test(raw)) invalidRequest();
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value > 2_147_483_647) invalidRequest();
  return value;
}

function isUndoCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100000;
}

function undoPreviewFromFunction(raw: unknown): MemberImportUndoPreview {
  if (!isRecord(raw)) throw new CustomerDomainError('INTERNAL_ERROR');
  if (raw.state === 'not_found') throw new CustomerDomainError('NOT_FOUND');
  if (raw.state === 'inactive') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
  if (raw.state === 'expired') throw new CustomerDomainError('IMPORT_UNDO_EXPIRED');
  if (raw.state !== 'available' && raw.state !== 'started' && raw.state !== 'done') {
    throw new CustomerDomainError('INTERNAL_ERROR');
  }
  const rawReasons = raw.keptByReason;
  const rawMembers = raw.members;
  if (!isUndoCount(raw.removable) || !isUndoCount(raw.kept) || !isRecord(rawReasons)
    || !Array.isArray(rawMembers) || rawMembers.length > 51) {
    throw new CustomerDomainError('INTERNAL_ERROR');
  }
  const keptByReason: Record<MemberImportUndoReason, number> = { payment: 0, archive: 0, move: 0, message: 0, group: 0, edit: 0 };
  for (const reason of UNDO_REASONS) {
    const value = rawReasons[reason];
    if (!isUndoCount(value)) throw new CustomerDomainError('INTERNAL_ERROR');
    keptByReason[reason] = value;
  }
  const members: MemberImportUndoMember[] = [];
  for (const entry of rawMembers) {
    if (!isRecord(entry) || typeof entry.memberCode !== 'number' || !Number.isInteger(entry.memberCode)
      || entry.memberCode < 1 || typeof entry.fullName !== 'string'
      || typeof entry.savedAt !== 'string' || !UNDO_INSTANT.test(entry.savedAt)) {
      throw new CustomerDomainError('INTERNAL_ERROR');
    }
    const reason = entry.reason === null ? null : UNDO_REASONS.find((known) => known === entry.reason);
    if (reason === undefined) throw new CustomerDomainError('INTERNAL_ERROR');
    members.push({
      memberCode: entry.memberCode,
      fullName: entry.fullName,
      savedAt: entry.savedAt,
      reason,
    });
  }
  return {
    state: raw.state,
    removable: raw.removable,
    kept: raw.kept,
    keptByReason,
    members: members.slice(0, 50),
    hasMore: members.length > 50,
  };
}

function jsonArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

const ROW_ERROR_FIELDS = ['fullName', 'firstName', 'lastName', 'phone', 'email', 'planName', 'endDate'] as const;
const ROW_ERROR_CODES = ['NAME_TOO_LONG', 'INVALID_PHONE', 'INVALID_EMAIL', 'UNCLEAR_DATE', 'NAME_REQUIRED', 'PLAN_NAME_TOO_LONG', 'PLAN_REQUIRED'] as const;

function rowErrors(value: unknown): ImportDraftRowError[] {
  const errors: ImportDraftRowError[] = [];
  for (const item of jsonArray(value)) {
    if (!isRecord(item)) continue;
    const field = ROW_ERROR_FIELDS.find((known) => known === item.field);
    const code = ROW_ERROR_CODES.find((known) => known === item.code);
    if (field && code) errors.push({ field, code });
  }
  return errors;
}

function optionalText(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function duplicateMatches(value: unknown): ImportDraftDuplicateMatch[] {
  const matches: ImportDraftDuplicateMatch[] = [];
  for (const item of jsonArray(value)) {
    if (!isRecord(item)) continue;
    if (item.kind === 'member' && typeof item.id === 'string' && typeof item.memberCode === 'string'
      && typeof item.fullName === 'string' && typeof item.firstName === 'string'
      && typeof item.lastName === 'string' && typeof item.siteId === 'string'
      && typeof item.siteName === 'string' && typeof item.samePhone === 'boolean'
      && typeof item.sameName === 'boolean' && typeof item.archived === 'boolean') {
      matches.push({
        kind: 'member', id: item.id, memberCode: item.memberCode, fullName: item.fullName,
        firstName: item.firstName, lastName: item.lastName, siteId: item.siteId,
        siteName: item.siteName, samePhone: item.samePhone, sameName: item.sameName,
        archived: item.archived, membershipEndDate: optionalText(item.membershipEndDate),
      });
    } else if (item.kind === 'row' && typeof item.rowNumber === 'number'
      && typeof item.samePhone === 'boolean' && typeof item.sameName === 'boolean') {
      matches.push({
        kind: 'row', rowNumber: item.rowNumber, fullName: optionalText(item.fullName),
        phone: optionalText(item.phone), samePhone: item.samePhone, sameName: item.sameName,
      });
    }
  }
  return matches;
}

function toDraftRow(record: RowRecord): ImportDraftRow {
  return {
    rowNumber: record.rowNumber,
    fullName: record.fullName,
    phone: record.phone,
    unreadablePhone: record.unreadablePhone,
    email: record.email,
    unreadableEmail: record.unreadableEmail,
    planName: record.planName,
    endDate: record.endDate,
    unreadableEndDate: record.unreadableEndDate,
    state: record.state,
    errorCodes: rowErrors(record.errorCodes),
    duplicateMatches: duplicateMatches(record.duplicateMatches),
    selected: record.selected,
    wasCorrected: record.wasCorrected,
  };
}

function toCounts(row: CountsRow | undefined): ImportDraftCounts {
  return {
    total: row?.total ?? 0,
    ready: row?.ready ?? 0,
    duplicate: row?.duplicate ?? 0,
    error: row?.error ?? 0,
    skipped: row?.skipped ?? 0,
    corrected: row?.corrected ?? 0,
    selected: row?.selected ?? 0,
  };
}

function previewCountsOf(value: unknown): ImportDraftCounts {
  const source = isRecord(value) ? value : {};
  const count = (key: string) => {
    const entry = source[key];
    return typeof entry === 'number' && Number.isInteger(entry) && entry >= 0 ? entry : 0;
  };
  return {
    total: count('total'),
    ready: count('ready'),
    duplicate: count('duplicate'),
    error: count('error'),
    skipped: count('skipped'),
    corrected: count('corrected'),
    selected: count('selected'),
  };
}

function plural(count: number, singular: string, pluralValue = `${singular}s`): string {
  return count > 1 ? pluralValue : singular;
}

function organizationAllowsNewMembers(status: CustomerScope['organizationStatus']): boolean {
  return status === 'active';
}

function toFreePlaces(row: FreePlacesRow | undefined): ImportDraftFreePlaces {
  const memberLimit = row?.memberLimit ?? null;
  const membersUsed = row?.membersUsed ?? 0;
  return {
    memberLimit,
    membersUsed,
    freePlaces: memberLimit === null ? null : Math.max(memberLimit - membersUsed, 0),
  };
}

function toSummary(record: DraftRecord, counts: ImportDraftCounts): ImportDraftSummary {
  return {
    id: record.id,
    siteId: record.siteId,
    siteName: record.siteName,
    status: record.status,
    totalRows: record.totalRows,
    counts,
    savedOnPurpose: record.savedOnPurpose,
    expiresAt: record.expiresAt,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function uuidArray(ids: readonly string[]): SQL {
  if (ids.length === 0) return sql`ARRAY[]::uuid[]`;
  return sql`ARRAY[${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`;
}

const PLAN_KEY = (column: SQL): SQL => sql`lower(btrim(${column}))`;

function activePlanCountsCte(organizationId: string): SQL {
  return sql`plan_counts AS (
    SELECT ${PLAN_KEY(sql`p.name`)} AS plan_key, count(*)::int AS n
    FROM app.membership_plans p
    WHERE p.organization_id = ${organizationId}::uuid AND p.is_active
    GROUP BY ${PLAN_KEY(sql`p.name`)}
  )`;
}

function intArray(values: readonly number[]): SQL {
  if (values.length === 0) return sql`ARRAY[]::int[]`;
  return sql`ARRAY[${sql.join(values.map((value) => sql`${value}::int`), sql`, `)}]::int[]`;
}

function chunked<T>(values: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < values.length; index += size) {
    chunks.push(values.slice(index, index + size));
  }
  return chunks;
}

type InsertRow = {
  row_number: number;
  full_name: string | null;
  phone: string | null;
  unreadable_phone: string | null;
  email: string | null;
  unreadable_email: string | null;
  plan_name: string | null;
  end_date: string | null;
  unreadable_end_date: string | null;
  state: MemberImportRowState;
  error_codes: ImportDraftRowError[];
};

@Injectable()
export class MemberImportDraftsService {
  constructor(private readonly gate: CredentialGateService) {}

  private async ownerScope(tx: DatabaseTransaction, user: AuthenticatedUser, organizationId: string): Promise<CustomerScope> {
    const scope = await resolveScope(tx, user.id, organizationId);
    if (scope.role !== 'owner') {
      throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
    }
    if (scope.organizationStatus !== 'active') {
      throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
    }
    return scope;
  }

  private async ownerScopeAllowInactive(
    tx: DatabaseTransaction,
    user: AuthenticatedUser,
    organizationId: string,
  ): Promise<CustomerScope> {
    const scope = await resolveScope(tx, user.id, organizationId);
    if (scope.role !== 'owner') {
      throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
    }
    return scope;
  }

  private async lockAndResolveOwnerScope(
    tx: DatabaseTransaction,
    user: AuthenticatedUser,
    organizationId: string,
  ): Promise<CustomerScope> {
    await acquireOrganizationMutex(tx, organizationId);
    await tx.execute(sql`
      SELECT pg_advisory_xact_lock(hashtextextended(${organizationId}::text, 230031))
    `);
    const scope = await resolveScope(tx, user.id, organizationId);
    if (scope.role !== 'owner') {
      throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
    }
    return scope;
  }

  private async clearRunLease(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
    token: string,
  ): Promise<void> {
    await tx.execute(sql`
      UPDATE app.member_import_drafts
      SET run_token = NULL, run_lease_until = NULL, updated_at = now()
      WHERE organization_id = ${organizationId}::uuid AND id = ${draftId}::uuid
        AND run_token = ${token}::uuid
    `);
  }

  private async stoppedForInactiveOrganization(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
    token: string,
  ): Promise<MemberImportResult> {
    await this.clearRunLease(tx, organizationId, draftId, token);
    const snapshot = await this.loadResultSnapshot(tx, organizationId, draftId);
    if (!snapshot || !snapshot.draft.confirmedAt) throw new CustomerDomainError('NOT_FOUND');
    return this.toImportResult(snapshot.draft, snapshot.freePlaces, {
      blockedReason: 'ORGANIZATION_NOT_ACTIVE',
      canContinue: false,
    });
  }

  private async assertSite(tx: DatabaseTransaction, organizationId: string, siteId: string): Promise<void> {
    const [site] = await tx
      .select({ id: sites.id })
      .from(sites)
      .where(and(eq(sites.organizationId, organizationId), eq(sites.id, siteId)))
      .limit(1);
    if (!site) throw new CustomerDomainError('NOT_FOUND');
  }

  private async purgeExpired(tx: DatabaseTransaction, organizationId: string, exceptDraftId?: string): Promise<void> {
    if (exceptDraftId) {
      await tx.execute(sql`
        DELETE FROM app.member_import_drafts
        WHERE organization_id = ${organizationId}::uuid
          AND id <> ${exceptDraftId}::uuid
          AND status = 'draft'
          AND expires_at <= now()
      `);
      return;
    }
    await tx.execute(sql`
      DELETE FROM app.member_import_drafts
      WHERE organization_id = ${organizationId}::uuid
        AND status = 'draft'
        AND expires_at <= now()
    `);
  }

  private async cancelledEventExists(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
  ): Promise<boolean> {
    const [row] = await tx.execute<{ id: string }>(sql`
      SELECT id FROM private.audit_events
      WHERE organization_id = ${organizationId}::uuid
        AND resource_type = 'member_import'
        AND resource_id = ${draftId}::uuid
        AND event_type = 'member_import.cancelled'
        AND history_category IS NOT NULL
      LIMIT 1
    `);
    return Boolean(row);
  }

  private async loadDraft(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
    lock: boolean,
  ): Promise<DraftRecord | null> {
    const lockClause = lock ? sql`FOR UPDATE OF draft` : sql``;
    const [row] = await tx.execute<DraftRecord>(sql`
      SELECT draft.id, draft.site_id AS "siteId", site.name AS "siteName", draft.status,
        draft.total_rows AS "totalRows", draft.saved_on_purpose AS "savedOnPurpose",
        to_char(draft.expires_at AT TIME ZONE 'UTC', ${ISO_UTC}) AS "expiresAt",
        to_char(draft.created_at AT TIME ZONE 'UTC', ${ISO_UTC}) AS "createdAt",
        to_char(draft.updated_at AT TIME ZONE 'UTC', ${ISO_UTC}) AS "updatedAt",
        (draft.expires_at <= now()) AS expired
      FROM app.member_import_drafts draft
      JOIN app.sites site ON site.organization_id = draft.organization_id AND site.id = draft.site_id
      WHERE draft.organization_id = ${organizationId}::uuid AND draft.id = ${draftId}::uuid
      ${lockClause}
    `);
    return row ?? null;
  }

  private async missingDraftFailure(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
  ): Promise<FailureCode> {
    return (await this.cancelledEventExists(tx, organizationId, draftId))
      ? 'IMPORT_DRAFT_CANCELLED'
      : 'NOT_FOUND';
  }

  private async expireDraft(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
  ): Promise<FailureCode> {
    await tx.execute(sql`
      DELETE FROM app.member_import_drafts
      WHERE organization_id = ${organizationId}::uuid AND id = ${draftId}::uuid AND status = 'draft'
    `);
    return 'IMPORT_DRAFT_EXPIRED';
  }

  private async loadCounts(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
  ): Promise<ImportDraftCounts> {
    const [row] = await tx.execute<CountsRow>(sql`
      SELECT count(*)::int AS total,
        count(*) FILTER (WHERE state = 'ready')::int AS ready,
        count(*) FILTER (WHERE state = 'duplicate')::int AS duplicate,
        count(*) FILTER (WHERE state = 'error')::int AS error,
        count(*) FILTER (WHERE state = 'skipped')::int AS skipped,
        count(*) FILTER (WHERE was_corrected)::int AS corrected,
        count(*) FILTER (WHERE selected)::int AS selected
      FROM app.member_import_rows
      WHERE organization_id = ${organizationId}::uuid AND draft_id = ${draftId}::uuid
    `);
    return toCounts(row);
  }

  private async loadFreePlaces(
    tx: DatabaseTransaction,
    organizationId: string,
  ): Promise<ImportDraftFreePlaces> {
    const [row] = await tx.execute<FreePlacesRow>(sql`
      SELECT subscription.member_limit AS "memberLimit",
        COALESCE(
          subscription.members_used,
          (SELECT count(*)::int FROM app.customers customer
            WHERE customer.organization_id = ${organizationId}::uuid AND customer.archived_at IS NULL)
        ) AS "membersUsed"
      FROM (SELECT 1) AS single
      LEFT JOIN LATERAL (
        SELECT member_limit, members_used
        FROM private.owner_gym_subscription(${organizationId}::uuid)
        LIMIT 1
      ) AS subscription ON true
    `);
    return toFreePlaces(row);
  }

  private async loadSummary(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
  ): Promise<ImportDraftSummary | null> {
    const draft = await this.loadDraft(tx, organizationId, draftId, false);
    if (!draft) return null;
    const counts = await this.loadCounts(tx, organizationId, draftId);
    return toSummary(draft, counts);
  }

  private async refreshRows(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
    ids?: readonly string[],
  ): Promise<void> {
    if (ids && ids.length === 0) return;
    if (!ids || ids.length > SMALL_REFRESH_ROWS) {
      await tx.execute(sql`
        SELECT set_config('enable_nestloop', 'off', true), set_config('jit', 'off', true)
      `);
    }
    const targetFilter = ids ? sql`AND id = ANY (${uuidArray(ids)})` : sql``;
    await tx.execute(sql`
      WITH targets AS (
        SELECT id, phone, name_key, state, error_codes
        FROM app.member_import_rows
        WHERE organization_id = ${organizationId}::uuid
          AND draft_id = ${draftId}::uuid
          ${targetFilter}
      ), eligible AS (
        SELECT * FROM targets
        WHERE state <> 'skipped' AND error_codes = '[]'::jsonb
      ), draft_eligible AS (
        SELECT id, row_number, full_name, phone, name_key
        FROM app.member_import_rows
        WHERE organization_id = ${organizationId}::uuid
          AND draft_id = ${draftId}::uuid
          AND state <> 'skipped'
          AND error_codes = '[]'::jsonb
      ), draft_phone_candidates AS MATERIALIZED (
        SELECT ranked.id, ranked.row_number, ranked.full_name, ranked.phone
        FROM (
          SELECT candidate.id, candidate.row_number, candidate.full_name, candidate.phone,
            row_number() OVER (
              PARTITION BY candidate.phone
              ORDER BY candidate.row_number ASC
            ) AS place
          FROM draft_eligible candidate
          WHERE candidate.phone IS NOT NULL
        ) ranked
        WHERE ranked.place <= 6
      ), draft_name_candidates AS MATERIALIZED (
        SELECT ranked.id, ranked.row_number, ranked.full_name, ranked.phone, ranked.name_key
        FROM (
          SELECT candidate.id, candidate.row_number, candidate.full_name, candidate.phone,
            candidate.name_key,
            row_number() OVER (
              PARTITION BY candidate.name_key
              ORDER BY candidate.row_number ASC
            ) AS place
          FROM draft_eligible candidate
          WHERE candidate.name_key IS NOT NULL
        ) ranked
        WHERE ranked.place <= 6
      ), gym_customers AS MATERIALIZED (
        SELECT customer.id, customer.member_code, customer.full_name, customer.first_name,
          customer.last_name, customer.site_id, site.name AS site_name, customer.archived_at,
          customer.phone, customer.created_at, customer.search_key
        FROM app.customers customer
        JOIN app.sites site
          ON site.organization_id = customer.organization_id AND site.id = customer.site_id
        WHERE customer.organization_id = ${organizationId}::uuid
      ), target_phones AS MATERIALIZED (
        SELECT DISTINCT phone
        FROM eligible
        WHERE phone IS NOT NULL
      ), target_name_keys AS MATERIALIZED (
        SELECT DISTINCT name_key FROM eligible WHERE name_key IS NOT NULL
      ), customer_phone_candidates AS MATERIALIZED (
        SELECT ranked.id, ranked.phone
        FROM (
          SELECT customer.id, customer.phone,
            row_number() OVER (
              PARTITION BY customer.phone
              ORDER BY customer.created_at DESC, customer.id DESC
            ) AS place
          FROM gym_customers customer
          WHERE customer.phone IS NOT NULL
            AND EXISTS (
              SELECT 1
              FROM target_phones
              WHERE target_phones.phone = customer.phone
            )
        ) ranked
        WHERE ranked.place <= 6
      ), customer_forms AS MATERIALIZED (
        SELECT DISTINCT split.customer_id, E'\n' || split.form || E'\n' AS form_key
        FROM (
          SELECT customer.id AS customer_id,
            pg_catalog.unnest(pg_catalog.string_to_array(customer.search_key, E'\n')) AS form
          FROM gym_customers customer
        ) split
        WHERE split.form <> ''
      ), matched_customer_forms AS MATERIALIZED (
        SELECT ranked.name_key, ranked.customer_id
        FROM (
          SELECT keys.name_key, forms.customer_id,
            row_number() OVER (
              PARTITION BY keys.name_key
              ORDER BY customer.created_at DESC, customer.id DESC
            ) AS place
          FROM target_name_keys keys
          JOIN customer_forms forms ON forms.form_key = keys.name_key
          JOIN gym_customers customer ON customer.id = forms.customer_id
        ) ranked
        WHERE ranked.place <= 6
      ), phone_pairs AS (
        SELECT target.id AS target_id, customer.id AS customer_id
        FROM eligible target
        JOIN customer_phone_candidates customer
          ON target.phone IS NOT NULL AND customer.phone = target.phone
      ), name_pairs AS (
        SELECT target.id AS target_id, matched.customer_id
        FROM eligible target
        JOIN matched_customer_forms matched ON matched.name_key = target.name_key
      ), member_pair_flags AS (
        SELECT target_id, customer_id,
          bool_or(by_phone) AS same_phone, bool_or(by_name) AS same_name
        FROM (
          SELECT target_id, customer_id, true AS by_phone, false AS by_name FROM phone_pairs
          UNION ALL
          SELECT target_id, customer_id, false, true FROM name_pairs
        ) AS pairs
        GROUP BY target_id, customer_id
      ), ranked_members AS (
        SELECT flags.target_id, customer.*, flags.same_phone, flags.same_name,
          row_number() OVER (
            PARTITION BY flags.target_id
            ORDER BY flags.same_phone DESC, customer.created_at DESC, customer.id DESC
          ) AS place
        FROM member_pair_flags flags
        JOIN gym_customers customer ON customer.id = flags.customer_id
      ), limited_members AS MATERIALIZED (
        SELECT * FROM ranked_members WHERE place <= 5
      ), member_matches AS MATERIALIZED (
        SELECT target.id AS row_id,
          COALESCE(jsonb_agg(jsonb_build_object(
            'kind', 'member', 'id', found.id, 'memberCode', found.member_code::text,
            'fullName', found.full_name, 'firstName', COALESCE(found.first_name, found.full_name),
            'lastName', COALESCE(found.last_name, ''), 'siteId', found.site_id,
            'siteName', found.site_name, 'samePhone', found.same_phone, 'sameName', found.same_name,
            'archived', found.archived_at IS NOT NULL, 'membershipEndDate', (
              SELECT max(membership.end_date)::text FROM app.memberships membership
              WHERE membership.organization_id = ${organizationId}::uuid
                AND membership.site_id = found.site_id
                AND membership.customer_id = found.id
                AND membership.status <> 'cancelled'
            )
          ) ORDER BY found.place) FILTER (WHERE found.id IS NOT NULL), '[]'::jsonb) AS matches
        FROM eligible target
        LEFT JOIN limited_members found ON found.target_id = target.id
        GROUP BY target.id
      ), phone_row_pairs AS (
        SELECT target.id AS target_id, other.id AS other_id
        FROM eligible target
        JOIN draft_phone_candidates other
          ON other.id <> target.id
            AND target.phone IS NOT NULL
            AND other.phone = target.phone
      ), name_row_pairs AS (
        SELECT target.id AS target_id, other.id AS other_id
        FROM eligible target
        JOIN draft_name_candidates other
          ON other.id <> target.id
            AND target.name_key IS NOT NULL
            AND other.name_key = target.name_key
      ), row_pair_flags AS (
        SELECT target_id, other_id,
          bool_or(by_phone) AS same_phone, bool_or(by_name) AS same_name
        FROM (
          SELECT target_id, other_id, true AS by_phone, false AS by_name FROM phone_row_pairs
          UNION ALL
          SELECT target_id, other_id, false, true FROM name_row_pairs
        ) AS pairs
        GROUP BY target_id, other_id
      ), ranked_rows AS (
        SELECT flags.target_id, other.id, other.row_number, other.full_name, other.phone,
          flags.same_phone, flags.same_name,
          row_number() OVER (
            PARTITION BY flags.target_id
            ORDER BY flags.same_phone DESC, other.row_number
          ) AS place
        FROM row_pair_flags flags
        JOIN draft_eligible other ON other.id = flags.other_id
      ), limited_rows AS MATERIALIZED (
        SELECT * FROM ranked_rows WHERE place <= 5
      ), row_matches AS MATERIALIZED (
        SELECT target.id AS row_id,
          COALESCE(jsonb_agg(jsonb_build_object(
            'kind', 'row', 'rowNumber', found.row_number, 'fullName', found.full_name,
            'phone', found.phone, 'samePhone', found.same_phone, 'sameName', found.same_name
          ) ORDER BY found.same_phone DESC, found.row_number)
          FILTER (WHERE found.id IS NOT NULL), '[]'::jsonb) AS matches
        FROM eligible target
        LEFT JOIN limited_rows found ON found.target_id = target.id
        GROUP BY target.id
      ), combined AS (
        SELECT target.id AS row_id,
          COALESCE(member.matches, '[]'::jsonb) || COALESCE(row_match.matches, '[]'::jsonb) AS matches
        FROM targets target
        LEFT JOIN member_matches member ON member.row_id = target.id
        LEFT JOIN row_matches row_match ON row_match.row_id = target.id
      )
      UPDATE app.member_import_rows target_row
      SET duplicate_matches = CASE
            WHEN target_row.state = 'skipped' OR target_row.error_codes <> '[]'::jsonb THEN '[]'::jsonb
            ELSE combined.matches
          END,
          state = CASE
            WHEN target_row.state = 'skipped' THEN 'skipped'
            WHEN target_row.error_codes <> '[]'::jsonb THEN 'error'
            WHEN jsonb_array_length(combined.matches) > 0 THEN 'duplicate'
            ELSE 'ready'
          END,
          selected = CASE
            WHEN target_row.state = 'skipped' OR target_row.error_codes <> '[]'::jsonb
              OR jsonb_array_length(combined.matches) > 0 THEN false
            ELSE target_row.selected
          END,
          updated_at = now()
      FROM combined
      WHERE target_row.id = combined.row_id
        AND target_row.organization_id = ${organizationId}::uuid
        AND target_row.draft_id = ${draftId}::uuid
    `);
  }

  private async insertRows(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
    rows: readonly InsertRow[],
  ): Promise<void> {
    for (const rowsChunk of chunked(rows, 500)) {
      await tx.execute(sql`
        WITH ${activePlanCountsCte(organizationId)}
        INSERT INTO app.member_import_rows (
          organization_id, draft_id, row_number, full_name, phone, unreadable_phone, email,
          unreadable_email, plan_name, end_date, unreadable_end_date, state, error_codes,
          duplicate_matches, selected, was_corrected
        )
        SELECT ${organizationId}::uuid, ${draftId}::uuid, input.row_number, input.full_name,
          input.phone, input.unreadable_phone, input.email, input.unreadable_email,
          input.plan_name, input.end_date, input.unreadable_end_date,
          CASE WHEN input.end_date IS NOT NULL AND COALESCE(plan_counts.n, 0) <> 1 THEN 'error' ELSE input.state END,
          input.error_codes || CASE WHEN input.end_date IS NOT NULL AND COALESCE(plan_counts.n, 0) <> 1
            THEN '[{"field":"planName","code":"PLAN_REQUIRED"}]'::jsonb ELSE '[]'::jsonb END, '[]'::jsonb, false, false
        FROM jsonb_to_recordset(${JSON.stringify(rowsChunk)}::jsonb) AS input(
          row_number integer, full_name varchar(201), phone varchar(30),
          unreadable_phone varchar(1000), email varchar(255), unreadable_email varchar(1000),
          plan_name varchar(151), end_date date, unreadable_end_date varchar(1000),
          state text, error_codes jsonb
        )
        LEFT JOIN plan_counts ON plan_counts.plan_key = ${PLAN_KEY(sql`input.plan_name`)}
      `);
    }
  }

  private async loadTransitionDraft(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
    lock: boolean,
  ): Promise<TransitionDraft | null> {
    const lockClause = lock ? sql`FOR UPDATE OF draft` : sql``;
    const [row] = await tx.execute<TransitionDraft>(sql`
      SELECT draft.id, draft.site_id AS "siteId", draft.status,
        (draft.expires_at <= now()) AS "draftExpired",
        (draft.confirmed_at IS NOT NULL AND draft.confirmed_at <= now() - interval '7 days') AS expired,
        (draft.run_token IS NOT NULL AND draft.run_lease_until IS NOT NULL
          AND draft.run_lease_until > now()) AS "leaseActive",
        to_char(draft.confirmed_at AT TIME ZONE 'UTC', ${ISO_UTC}) AS "confirmedAt"
      FROM app.member_import_drafts draft
      WHERE draft.organization_id = ${organizationId}::uuid AND draft.id = ${draftId}::uuid
      ${lockClause}
    `);
    return row ?? null;
  }

  private async loadResultSnapshot(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
  ): Promise<ResultSnapshot | null> {
    const [draft] = await tx.execute<ResultDraftRow>(sql`
      SELECT draft.id, draft.site_id AS "siteId", site.name AS "siteName", draft.status,
        to_char(draft.confirmed_at AT TIME ZONE 'UTC', ${ISO_UTC}) AS "confirmedAt",
        to_char((draft.confirmed_at + interval '7 days') AT TIME ZONE 'UTC', ${ISO_UTC}) AS "expiresAt",
        (draft.confirmed_at IS NOT NULL
          AND draft.confirmed_at <= now() - interval '7 days') AS expired,
        (draft.status = 'importing'
          AND draft.run_lease_until IS NOT NULL AND draft.run_lease_until > now()
          AND draft.confirmed_at IS NOT NULL AND draft.confirmed_at > now() - interval '7 days') AS running,
        CASE
          WHEN draft.undone_at IS NOT NULL THEN 'done'
          WHEN draft.undo_started_at IS NOT NULL THEN 'started'
          WHEN draft.last_saved_at IS NOT NULL
            AND draft.confirmed_at IS NOT NULL
            AND LEAST(draft.last_saved_at + interval '24 hours', draft.confirmed_at + interval '192 hours') > now()
            THEN 'available'
          ELSE 'none'
        END AS "undoState",
        CASE
          WHEN draft.last_saved_at IS NULL OR draft.confirmed_at IS NULL OR draft.undone_at IS NOT NULL
            OR LEAST(draft.last_saved_at + interval '24 hours', draft.confirmed_at + interval '192 hours') <= now()
            THEN NULL
          ELSE to_char(
            LEAST(draft.last_saved_at + interval '24 hours', draft.confirmed_at + interval '192 hours')
              AT TIME ZONE 'UTC',
            ${ISO_UTC}
          )
        END AS "undoDeadline",
        draft.undo_removed_count AS "undoRemoved",
        draft.undo_kept_count AS "undoKept",
        draft.preview_counts AS "previewCounts",
        draft.imported_count AS "importedCount", draft.refused_count AS "refusedCount",
        draft.skipped_count AS "skippedCount", draft.waiting_count AS "waitingCount",
        (
          draft.confirmed_at IS NOT NULL
          AND draft.confirmed_at > now() - interval '7 days'
          AND EXISTS (
            SELECT 1 FROM app.member_import_rows refused
            WHERE refused.organization_id = draft.organization_id
              AND refused.draft_id = draft.id
              AND refused.outcome = 'refused'
          )
        ) AS "refusedCsvAvailable"
      FROM app.member_import_drafts draft
      JOIN app.sites site
        ON site.organization_id = draft.organization_id AND site.id = draft.site_id
      WHERE draft.organization_id = ${organizationId}::uuid AND draft.id = ${draftId}::uuid
    `);
    if (!draft) return null;
    const freePlaces = await this.loadFreePlaces(tx, organizationId);
    return { draft, freePlaces };
  }

  private toImportResult(
    draft: ResultDraftRow,
    freePlaces: ImportDraftFreePlaces,
    override?: { blockedReason?: MemberImportBlockedReason | null; canContinue?: boolean },
  ): MemberImportResult {
    const status = draft.status === 'imported' ? 'imported' : 'importing';
    const counts: MemberImportResultCounts = {
      imported: draft.importedCount,
      refused: draft.refusedCount,
      skipped: draft.skippedCount,
      waiting: draft.waitingCount,
    };
    const computedBlocked: MemberImportBlockedReason | null = status !== 'importing'
      ? null
      : draft.expired
        ? 'IMPORT_EXPIRED'
        : counts.waiting > 0 && freePlaces.freePlaces === 0
          ? 'MEMBER_LIMIT_REACHED'
          : null;
    const blockedReason = override?.blockedReason !== undefined ? override.blockedReason : computedBlocked;
    const canContinue = override?.canContinue ?? (
      status === 'importing' && !draft.running && !draft.expired
      && (counts.waiting === 0 || freePlaces.freePlaces === null || freePlaces.freePlaces > 0)
    );
    return {
      draftId: draft.id,
      siteId: draft.siteId,
      siteName: draft.siteName,
      status,
      running: draft.running,
      canContinue,
      blockedReason,
      undo: {
        state: draft.undoState,
        availableUntil: draft.undoState === 'available' || draft.undoState === 'started'
          ? draft.undoDeadline
          : null,
        removed: draft.undoRemoved,
        kept: draft.undoKept,
      },
      confirmedAt: draft.confirmedAt,
      expiresAt: draft.expiresAt,
      expired: draft.expired,
      previewCounts: previewCountsOf(draft.previewCounts),
      counts,
      freePlaces,
      refusedCsvAvailable: draft.refusedCsvAvailable,
    };
  }

  private async purgeExpiredDraftRowsIfInactive(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
  ): Promise<void> {
    const [state] = await tx.execute<{ canPurge: boolean }>(sql`
      SELECT (
        draft.confirmed_at IS NOT NULL
        AND draft.confirmed_at <= now() - interval '7 days'
        AND (draft.run_lease_until IS NULL OR draft.run_lease_until <= now())
      ) AS "canPurge"
      FROM app.member_import_drafts draft
      WHERE draft.organization_id = ${organizationId}::uuid AND draft.id = ${draftId}::uuid
      FOR UPDATE OF draft
    `);
    if (!state?.canPurge) return;
    await tx.execute(sql`
      UPDATE app.member_import_drafts draft
      SET run_token = NULL, run_lease_until = NULL, updated_at = now()
      WHERE draft.organization_id = ${organizationId}::uuid AND draft.id = ${draftId}::uuid
        AND (draft.run_token IS NOT NULL OR draft.run_lease_until IS NOT NULL)
    `);
    await tx.execute(sql`
      DELETE FROM app.member_import_rows
      WHERE organization_id = ${organizationId}::uuid AND draft_id = ${draftId}::uuid
    `);
  }

  private async processImportGroup(
    tx: DatabaseTransaction,
    user: AuthenticatedUser,
    organizationId: string,
    draftId: string,
    token: string,
  ): Promise<ImportGroupOutcome> {
    const scope = await this.lockAndResolveOwnerScope(tx, user, organizationId);
    if (!organizationAllowsNewMembers(scope.organizationStatus)) {
      return { kind: 'stopped', result: await this.stoppedForInactiveOrganization(tx, scope.organizationId, draftId, token) };
    }
    const [leased] = await tx.execute<{ siteId: string; waitingCount: number }>(sql`
      UPDATE app.member_import_drafts draft
      SET run_lease_until = now() + interval '30 seconds', updated_at = now()
      WHERE draft.organization_id = ${scope.organizationId}::uuid AND draft.id = ${draftId}::uuid
        AND draft.status = 'importing'
        AND draft.run_token = ${token}::uuid
        AND draft.run_lease_until > now()
        AND draft.confirmed_at IS NOT NULL
        AND draft.confirmed_at > now() - interval '7 days'
      RETURNING draft.site_id AS "siteId", draft.waiting_count AS "waitingCount"
    `);
    if (!leased) {
      const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
      if (!snapshot || !snapshot.draft.confirmedAt) throw new CustomerDomainError('NOT_FOUND');
      return { kind: 'stopped', result: this.toImportResult(snapshot.draft, snapshot.freePlaces) };
    }
    await this.assertSite(tx, scope.organizationId, leased.siteId);
    if (leased.waitingCount === 0) return { kind: 'no_waiting' };

    const batchRows = await tx.execute<{ id: string }>(sql`
      SELECT id FROM app.member_import_rows
      WHERE organization_id = ${scope.organizationId}::uuid AND draft_id = ${draftId}::uuid
        AND outcome = 'waiting'
      ORDER BY row_number ASC
      LIMIT 200
    `);
    if (batchRows.length === 0) return { kind: 'no_waiting' };
    const batchIds = uuidArray(batchRows.map((row) => row.id));
    const [refusalResult] = await tx.execute<{ refusedCount: number; waitingCount: number | null }>(sql`
      WITH targets AS (
        SELECT id, phone, name_key, plan_name, end_date, error_codes
        FROM app.member_import_rows
        WHERE organization_id = ${scope.organizationId}::uuid
          AND draft_id = ${draftId}::uuid
          AND outcome = 'waiting'
          AND id = ANY (${batchIds})
      ), eligible AS (
        SELECT * FROM targets
        WHERE error_codes = '[]'::jsonb
      ), draft_eligible AS (
        SELECT id, row_number, full_name, phone, name_key
        FROM app.member_import_rows
        WHERE organization_id = ${scope.organizationId}::uuid
          AND draft_id = ${draftId}::uuid
          AND outcome = 'waiting'
          AND error_codes = '[]'::jsonb
      ), draft_phone_candidates AS MATERIALIZED (
        SELECT ranked.id, ranked.row_number, ranked.full_name, ranked.phone
        FROM (
          SELECT candidate.id, candidate.row_number, candidate.full_name, candidate.phone,
            row_number() OVER (
              PARTITION BY candidate.phone
              ORDER BY candidate.row_number ASC
            ) AS place
          FROM draft_eligible candidate
          WHERE candidate.phone IS NOT NULL
        ) ranked
        WHERE ranked.place <= 6
      ), draft_name_candidates AS MATERIALIZED (
        SELECT ranked.id, ranked.row_number, ranked.full_name, ranked.phone, ranked.name_key
        FROM (
          SELECT candidate.id, candidate.row_number, candidate.full_name, candidate.phone,
            candidate.name_key,
            row_number() OVER (
              PARTITION BY candidate.name_key
              ORDER BY candidate.row_number ASC
            ) AS place
          FROM draft_eligible candidate
          WHERE candidate.name_key IS NOT NULL
        ) ranked
        WHERE ranked.place <= 6
      ), gym_customers AS MATERIALIZED (
        SELECT customer.id, customer.phone, customer.created_at, customer.search_key
        FROM app.customers customer
        WHERE customer.organization_id = ${scope.organizationId}::uuid
      ), target_phones AS MATERIALIZED (
        SELECT DISTINCT phone FROM eligible WHERE phone IS NOT NULL
      ), target_name_keys AS MATERIALIZED (
        SELECT DISTINCT name_key FROM eligible WHERE name_key IS NOT NULL
      ), customer_phone_candidates AS MATERIALIZED (
        SELECT ranked.id, ranked.phone
        FROM (
          SELECT customer.id, customer.phone,
            row_number() OVER (
              PARTITION BY customer.phone
              ORDER BY customer.created_at DESC, customer.id DESC
            ) AS place
          FROM gym_customers customer
          WHERE customer.phone IS NOT NULL
            AND EXISTS (
              SELECT 1 FROM target_phones WHERE target_phones.phone = customer.phone
            )
        ) ranked
        WHERE ranked.place <= 6
      ), customer_forms AS MATERIALIZED (
        SELECT DISTINCT split.customer_id, E'\n' || split.form || E'\n' AS form_key
        FROM (
          SELECT customer.id AS customer_id,
            pg_catalog.unnest(pg_catalog.string_to_array(customer.search_key, E'\n')) AS form
          FROM gym_customers customer
        ) split
        WHERE split.form <> ''
      ), matched_customer_forms AS MATERIALIZED (
        SELECT ranked.name_key, ranked.customer_id
        FROM (
          SELECT keys.name_key, forms.customer_id,
            row_number() OVER (
              PARTITION BY keys.name_key
              ORDER BY customer.created_at DESC, customer.id DESC
            ) AS place
          FROM target_name_keys keys
          JOIN customer_forms forms ON forms.form_key = keys.name_key
          JOIN gym_customers customer ON customer.id = forms.customer_id
        ) ranked
        WHERE ranked.place <= 6
      ), phone_pairs AS (
        SELECT target.id AS target_id, customer.id AS customer_id
        FROM eligible target
        JOIN customer_phone_candidates customer
          ON target.phone IS NOT NULL AND customer.phone = target.phone
      ), name_pairs AS (
        SELECT target.id AS target_id, matched.customer_id
        FROM eligible target
        JOIN matched_customer_forms matched ON matched.name_key = target.name_key
      ), member_matches AS MATERIALIZED (
        SELECT DISTINCT target_id FROM (
          SELECT target_id FROM phone_pairs
          UNION ALL
          SELECT target_id FROM name_pairs
        ) matched
      ), phone_row_pairs AS (
        SELECT target.id AS target_id, other.id AS other_id
        FROM eligible target
        JOIN draft_phone_candidates other
          ON other.id <> target.id
            AND target.phone IS NOT NULL
            AND other.phone = target.phone
      ), name_row_pairs AS (
        SELECT target.id AS target_id, other.id AS other_id
        FROM eligible target
        JOIN draft_name_candidates other
          ON other.id <> target.id
            AND target.name_key IS NOT NULL
            AND other.name_key = target.name_key
      ), row_matches AS MATERIALIZED (
        SELECT DISTINCT target_id FROM (
          SELECT target_id FROM phone_row_pairs
          UNION ALL
          SELECT target_id FROM name_row_pairs
        ) matched
      ), ${activePlanCountsCte(scope.organizationId)}, decisions AS (
        SELECT target.id,
          CASE
            WHEN target.error_codes <> '[]'::jsonb THEN 'INVALID_ROW'
            WHEN target.end_date IS NOT NULL AND COALESCE(plan_counts.n, 0) <> 1 THEN 'INVALID_ROW'
            WHEN member_matches.target_id IS NOT NULL THEN 'DUPLICATE_MEMBER'
            WHEN row_matches.target_id IS NOT NULL THEN 'DUPLICATE_ROW'
            ELSE NULL
          END AS refusal_reason
        FROM targets target
        LEFT JOIN member_matches ON member_matches.target_id = target.id
        LEFT JOIN row_matches ON row_matches.target_id = target.id
        LEFT JOIN plan_counts ON plan_counts.plan_key = ${PLAN_KEY(sql`target.plan_name`)}
      ), refused AS (
        UPDATE app.member_import_rows target_row
        SET outcome = 'refused', refusal_reason = decisions.refusal_reason, updated_at = now()
        FROM decisions
        WHERE decisions.refusal_reason IS NOT NULL
          AND target_row.id = decisions.id
          AND target_row.organization_id = ${scope.organizationId}::uuid
          AND target_row.draft_id = ${draftId}::uuid
          AND target_row.outcome = 'waiting'
        RETURNING target_row.id
      ), draft_update AS (
        UPDATE app.member_import_drafts draft
        SET refused_count = draft.refused_count + (SELECT count(*)::int FROM refused),
          waiting_count = GREATEST(draft.waiting_count - (SELECT count(*)::int FROM refused), 0),
          updated_at = now()
        WHERE draft.organization_id = ${scope.organizationId}::uuid
          AND draft.id = ${draftId}::uuid
          AND draft.run_token = ${token}::uuid
        RETURNING draft.waiting_count AS "waitingCount"
      )
      SELECT (SELECT count(*)::int FROM refused) AS "refusedCount",
        (SELECT "waitingCount" FROM draft_update) AS "waitingCount"
    `);
    if (!refusalResult || refusalResult.waitingCount === null) {
      throw new CustomerDomainError('INTERNAL_ERROR');
    }
    let waitingCount = refusalResult.waitingCount;
    if (waitingCount === 0) return { kind: 'processed', waitingCount: 0 };

    const freePlaces = await this.loadFreePlaces(tx, scope.organizationId);
    if (freePlaces.freePlaces === 0) {
      await this.clearRunLease(tx, scope.organizationId, draftId, token);
      const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
      if (!snapshot || !snapshot.draft.confirmedAt) throw new CustomerDomainError('NOT_FOUND');
      return { kind: 'stopped', result: this.toImportResult(snapshot.draft, snapshot.freePlaces) };
    }

    const capacity = freePlaces.freePlaces;
    const limitClause = capacity === null ? sql`` : sql`LIMIT ${capacity}`;
    const importRows = await tx.execute<{
      id: string;
      rowNumber: number;
      fullName: string | null;
      phone: string | null;
      email: string | null;
      dated: boolean;
    }>(sql`
      SELECT id, row_number AS "rowNumber", full_name AS "fullName", phone, email,
        (end_date IS NOT NULL) AS dated
      FROM app.member_import_rows
      WHERE organization_id = ${scope.organizationId}::uuid
        AND draft_id = ${draftId}::uuid
        AND outcome = 'waiting'
        AND error_codes = '[]'::jsonb
        AND id = ANY (${batchIds})
      ORDER BY row_number ASC
      ${limitClause}
    `);
    if (importRows.length > 0) {
      const customersInput = importRows.map((row, position) => ({
        position,
        full_name: row.fullName,
        phone: row.phone,
        email: row.email,
      }));
      const inserted = await tx.execute<{ id: string; memberCode: number }>(sql`
        INSERT INTO app.customers (
          organization_id, site_id, full_name, first_name, last_name, phone, email, status, import_draft_id
        )
        SELECT ${scope.organizationId}::uuid, ${leased.siteId}::uuid,
          input.full_name, NULL::varchar(100), NULL::varchar(100),
          input.phone, input.email, 'active', ${draftId}::uuid
        FROM jsonb_to_recordset(${JSON.stringify(customersInput)}::jsonb)
          AS input(position integer, full_name varchar(201), phone varchar(30), email varchar(255))
        ORDER BY input.position
        RETURNING id, member_code AS "memberCode"
      `);
      if (inserted.length !== customersInput.length) {
        throw new CustomerDomainError('INTERNAL_ERROR');
      }
      const insertedInFileOrder = [...inserted].sort((left, right) => left.memberCode - right.memberCode);
      const links = insertedInFileOrder.map((customer, index) => ({
        row_id: importRows[index]?.id,
        customer_id: customer.id,
      }));
      const [linked] = await tx.execute<{ importedCount: number; waitingCount: number | null }>(sql`
        WITH linked AS (
          UPDATE app.member_import_rows target_row
          SET outcome = 'imported', customer_id = input.customer_id, updated_at = now()
          FROM jsonb_to_recordset(${JSON.stringify(links)}::jsonb)
            AS input(row_id uuid, customer_id uuid)
          WHERE target_row.organization_id = ${scope.organizationId}::uuid
            AND target_row.draft_id = ${draftId}::uuid
            AND target_row.outcome = 'waiting'
            AND target_row.id = input.row_id
          RETURNING target_row.id
        ), draft_update AS (
          UPDATE app.member_import_drafts draft
          SET imported_count = draft.imported_count + (SELECT count(*)::int FROM linked),
            waiting_count = GREATEST(draft.waiting_count - (SELECT count(*)::int FROM linked), 0),
            last_saved_at = now(),
            updated_at = now()
          WHERE draft.organization_id = ${scope.organizationId}::uuid
            AND draft.id = ${draftId}::uuid
            AND draft.run_token = ${token}::uuid
          RETURNING draft.waiting_count AS "waitingCount"
        )
        SELECT (SELECT count(*)::int FROM linked) AS "importedCount",
          (SELECT "waitingCount" FROM draft_update) AS "waitingCount"
      `);
      if (!linked || linked.importedCount !== customersInput.length || linked.waitingCount === null) {
        throw new CustomerDomainError('INTERNAL_ERROR');
      }
      const datedRowIds = importRows.filter((row) => row.dated).map((row) => row.id);
      if (datedRowIds.length > 0) {
        const [recorded] = await tx.execute<{ recorded: number }>(sql`
          SELECT private.record_imported_coverage(
            ${scope.organizationId}::uuid,
            ${draftId}::uuid,
            ${uuidArray(datedRowIds)}
          ) AS recorded
        `);
        if (!recorded || recorded.recorded !== datedRowIds.length) {
          throw new CustomerDomainError('INTERNAL_ERROR');
        }
      }
      waitingCount = linked.waitingCount;
    }
    return { kind: 'processed', waitingCount };
  }

  private async finalizeImport(
    user: AuthenticatedUser,
    organizationId: string,
    draftId: string,
    token: string,
  ): Promise<MemberImportResult> {
    const outcome = await this.gate.withAllowedIdentityWrite<TransactionOutcome<MemberImportResult>>(user, async (tx) => {
      const scope = await this.lockAndResolveOwnerScope(tx, user, organizationId);
      if (!organizationAllowsNewMembers(scope.organizationStatus)) {
        return await this.stoppedForInactiveOrganization(tx, scope.organizationId, draftId, token);
      }
      const [draft] = await tx.execute<{ siteId: string; status: MemberImportDraftStatus; tokenMatch: boolean }>(sql`
        SELECT draft.site_id AS "siteId", draft.status,
          (draft.run_token = ${token}::uuid) AS "tokenMatch"
        FROM app.member_import_drafts draft
        WHERE draft.organization_id = ${scope.organizationId}::uuid AND draft.id = ${draftId}::uuid
        FOR UPDATE OF draft
      `);
      if (!draft) return { failure: 'NOT_FOUND' };
      if (!draft.tokenMatch || draft.status === 'imported') {
        const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
        if (!snapshot || !snapshot.draft.confirmedAt) return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        return this.toImportResult(snapshot.draft, snapshot.freePlaces);
      }
      if (draft.status !== 'importing') return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
      const [counts] = await tx.execute<{
        imported: number;
        refused: number;
        skipped: number;
        waiting: number;
      }>(sql`
        SELECT count(*) FILTER (WHERE outcome = 'imported')::int AS imported,
          count(*) FILTER (WHERE outcome = 'refused')::int AS refused,
          count(*) FILTER (WHERE outcome = 'skipped')::int AS skipped,
          count(*) FILTER (WHERE outcome = 'waiting')::int AS waiting
        FROM app.member_import_rows
        WHERE organization_id = ${scope.organizationId}::uuid AND draft_id = ${draftId}::uuid
      `);
      if (!counts) throw new CustomerDomainError('INTERNAL_ERROR');
      if (counts.waiting > 0) {
        await tx.execute(sql`
          UPDATE app.member_import_drafts
          SET imported_count = ${counts.imported}, refused_count = ${counts.refused},
            skipped_count = ${counts.skipped}, waiting_count = ${counts.waiting},
            run_token = NULL, run_lease_until = NULL, updated_at = now()
          WHERE organization_id = ${scope.organizationId}::uuid AND id = ${draftId}::uuid
        `);
        const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
        if (!snapshot || !snapshot.draft.confirmedAt) throw new CustomerDomainError('INTERNAL_ERROR');
        return this.toImportResult(snapshot.draft, snapshot.freePlaces);
      }
      const [updated] = await tx.execute<{ id: string }>(sql`
        UPDATE app.member_import_drafts
        SET status = 'imported', imported_count = ${counts.imported}, refused_count = ${counts.refused},
          skipped_count = ${counts.skipped}, waiting_count = 0,
          run_token = NULL, run_lease_until = NULL, updated_at = now()
        WHERE organization_id = ${scope.organizationId}::uuid AND id = ${draftId}::uuid
          AND status = 'importing'
        RETURNING id
      `);
      if (!updated) {
        const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
        if (!snapshot || !snapshot.draft.confirmedAt) throw new CustomerDomainError('INTERNAL_ERROR');
        return this.toImportResult(snapshot.draft, snapshot.freePlaces);
      }
      await recordAuditEvent(tx, {
        actorAuthUserId: user.id,
        eventType: 'member_import.imported',
        organizationId: scope.organizationId,
        resourceType: 'member_import',
        resourceId: draftId,
        metadata: {
          imported: counts.imported,
          refused: counts.refused,
          skipped: counts.skipped,
          waiting: 0,
        },
        history: { category: 'member', siteId: draft.siteId },
      });
      const importedLabel = `${counts.imported} ${plural(counts.imported, 'membre')} enregistré${counts.imported > 1 ? 's' : ''}`;
      const message = counts.refused > 0
        ? `Import terminé : ${importedLabel}, ${counts.refused} ${plural(counts.refused, 'ligne')} refusée${counts.refused > 1 ? 's' : ''}.`
        : `Import terminé : ${importedLabel}.`;
      await addStaffNotification(tx, {
        organizationId: scope.organizationId,
        recipients: 'owners',
        siteId: draft.siteId,
        eventKey: `member_import.completed:${draftId}`,
        message,
        link: `/dashboard/members/import?organization=${scope.organizationId}&result=${draftId}`,
      });
      const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
      if (!snapshot || !snapshot.draft.confirmedAt) throw new CustomerDomainError('INTERNAL_ERROR');
      return this.toImportResult(snapshot.draft, snapshot.freePlaces);
    });
    if ('failure' in outcome) throw new CustomerDomainError(outcome.failure);
    return outcome;
  }

  private async releaseRunLeaseBestEffort(
    user: AuthenticatedUser,
    organizationId: string,
    draftId: string,
    token: string,
  ): Promise<void> {
    try {
      await this.gate.withAllowedIdentityWrite(user, async (tx) => {
        await tx.execute(sql`
          UPDATE app.member_import_drafts
          SET run_token = NULL, run_lease_until = NULL, updated_at = now()
          WHERE organization_id = ${organizationId}::uuid AND id = ${draftId}::uuid
            AND run_token = ${token}::uuid
        `);
      });
    } catch {
      return;
    }
  }

  private async runImport(
    user: AuthenticatedUser,
    organizationId: string,
    draftId: string,
    token: string,
  ): Promise<MemberImportResult> {
    try {
      for (let iteration = 0; iteration < 50; iteration += 1) {
        const outcome = await this.gate.withAllowedIdentityWrite(user, (tx) =>
          this.processImportGroup(tx, user, organizationId, draftId, token));
        if (outcome.kind === 'stopped') return outcome.result;
        if (outcome.kind === 'no_waiting' || outcome.waitingCount === 0) break;
      }
      return await this.finalizeImport(user, organizationId, draftId, token);
    } catch (error) {
      await this.releaseRunLeaseBestEffort(user, organizationId, draftId, token);
      throw error;
    }
  }

  async confirmImport(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
  ): Promise<MemberImportResult> {
    try {
      let organizationId = '';
      let draftId = '';
      const start = await this.gate.withAllowedIdentityWrite<ImportRunStart>(user, async (tx) => {
        organizationId = organizationHeader(rawOrganizationId);
        draftId = uuid(rawDraftId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draft = await this.loadTransitionDraft(tx, scope.organizationId, draftId, true);
        if (!draft) {
          return { failure: await this.missingDraftFailure(tx, scope.organizationId, draftId) };
        }
        if (draft.status === 'draft') {
          if (draft.draftExpired) {
            return { failure: await this.expireDraft(tx, scope.organizationId, draftId) };
          }
          const counts = await this.loadCounts(tx, scope.organizationId, draftId);
          if (counts.selected === 0) return { failure: 'IMPORT_SELECTION_EMPTY' };
          const token = randomUUID();
          await tx.execute(sql`
            UPDATE app.member_import_rows
            SET outcome = CASE WHEN selected THEN 'waiting' ELSE 'skipped' END,
              refusal_reason = NULL, customer_id = NULL, updated_at = now()
            WHERE organization_id = ${scope.organizationId}::uuid AND draft_id = ${draftId}::uuid
          `);
          const [claimed] = await tx.execute<{ id: string }>(sql`
            UPDATE app.member_import_drafts
            SET status = 'importing', confirmed_at = now(),
              preview_counts = ${JSON.stringify(counts)}::jsonb,
              imported_count = 0, refused_count = 0,
              skipped_count = ${counts.total - counts.selected}, waiting_count = ${counts.selected},
              run_token = ${token}::uuid, run_lease_until = now() + interval '30 seconds',
              updated_at = now()
            WHERE organization_id = ${scope.organizationId}::uuid AND id = ${draftId}::uuid
              AND status = 'draft'
            RETURNING id
          `);
          if (!claimed) return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
          return { kind: 'started', token };
        }
        if (draft.status !== 'importing' && draft.status !== 'imported') {
          return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        }
        if (!draft.confirmedAt) return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        if (draft.expired) {
          await this.purgeExpiredDraftRowsIfInactive(tx, scope.organizationId, draftId);
        }
        const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
        if (!snapshot || !snapshot.draft.confirmedAt) return { failure: 'NOT_FOUND' };
        return { kind: 'existing', result: this.toImportResult(snapshot.draft, snapshot.freePlaces) };
      });
      if ('failure' in start) throw new CustomerDomainError(start.failure);
      if (start.kind === 'existing') return start.result;
      return await this.runImport(user, organizationId, draftId, start.token);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async continueImport(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
  ): Promise<MemberImportResult> {
    try {
      let organizationId = '';
      let draftId = '';
      const start = await this.gate.withAllowedIdentityWrite<ImportRunStart>(user, async (tx) => {
        organizationId = organizationHeader(rawOrganizationId);
        draftId = uuid(rawDraftId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draft = await this.loadTransitionDraft(tx, scope.organizationId, draftId, true);
        if (!draft) {
          return { failure: await this.missingDraftFailure(tx, scope.organizationId, draftId) };
        }
        if ((draft.status !== 'importing' && draft.status !== 'imported') || !draft.confirmedAt) {
          return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        }
        if (draft.expired) {
          await this.purgeExpiredDraftRowsIfInactive(tx, scope.organizationId, draftId);
          const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
          if (!snapshot || !snapshot.draft.confirmedAt) return { failure: 'NOT_FOUND' };
          return { kind: 'existing', result: this.toImportResult(snapshot.draft, snapshot.freePlaces) };
        }
        if (draft.status === 'imported' || draft.leaseActive) {
          const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
          if (!snapshot || !snapshot.draft.confirmedAt) return { failure: 'NOT_FOUND' };
          return { kind: 'existing', result: this.toImportResult(snapshot.draft, snapshot.freePlaces) };
        }
        const token = randomUUID();
        const [acquired] = await tx.execute<{ id: string }>(sql`
          UPDATE app.member_import_drafts
          SET run_token = ${token}::uuid, run_lease_until = now() + interval '30 seconds',
            updated_at = now()
          WHERE organization_id = ${scope.organizationId}::uuid AND id = ${draftId}::uuid
            AND status = 'importing'
            AND (run_token IS NULL OR run_lease_until IS NULL OR run_lease_until <= now())
            AND confirmed_at IS NOT NULL AND confirmed_at > now() - interval '7 days'
          RETURNING id
        `);
        if (!acquired) {
          const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
          if (!snapshot || !snapshot.draft.confirmedAt) return { failure: 'NOT_FOUND' };
          return { kind: 'existing', result: this.toImportResult(snapshot.draft, snapshot.freePlaces) };
        }
        return { kind: 'started', token };
      });
      if ('failure' in start) throw new CustomerDomainError(start.failure);
      if (start.kind === 'existing') return start.result;
      return await this.runImport(user, organizationId, draftId, start.token);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async getImportResult(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
  ): Promise<MemberImportResult> {
    try {
      const outcome = await this.gate.withAllowedIdentityWrite<TransactionOutcome<MemberImportResult>>(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const draftId = uuid(rawDraftId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draft = await this.loadTransitionDraft(tx, scope.organizationId, draftId, false);
        if (!draft) {
          return { failure: await this.missingDraftFailure(tx, scope.organizationId, draftId) };
        }
        if ((draft.status !== 'importing' && draft.status !== 'imported') || !draft.confirmedAt) {
          return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        }
        if (draft.expired) {
          await this.purgeExpiredDraftRowsIfInactive(tx, scope.organizationId, draftId);
        }
        const snapshot = await this.loadResultSnapshot(tx, scope.organizationId, draftId);
        if (!snapshot || !snapshot.draft.confirmedAt) return { failure: 'NOT_FOUND' };
        return this.toImportResult(snapshot.draft, snapshot.freePlaces);
      });
      if ('failure' in outcome) throw new CustomerDomainError(outcome.failure);
      return outcome;
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async getImportUndoPreview(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
    rawGroup?: unknown,
    rawAfter?: unknown,
  ): Promise<MemberImportUndoPreview> {
    const group = parseUndoGroup(rawGroup);
    const after = parseUndoAfter(rawAfter);
    try {
      return await this.gate.withAllowedIdentityWrite(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const draftId = uuid(rawDraftId);
        const scope = await this.ownerScopeAllowInactive(tx, user, organizationId);
        const [row] = await tx.execute<{ preview: unknown }>(sql`
          SELECT private.import_undo_preview(
            ${scope.organizationId}::uuid, ${draftId}::uuid, ${group}, ${after}::integer
          ) AS preview
        `);
        if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
        return undoPreviewFromFunction(row.preview);
      });
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async undoImport(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
  ): Promise<MemberImportResult> {
    try {
      const organizationId = organizationHeader(rawOrganizationId);
      const draftId = uuid(rawDraftId);
      let after = 0;
      for (let iteration = 0; iteration < 11; iteration += 1) {
        const outcome = await this.gate.withAllowedIdentityWrite<UndoOutcome>(user, async (tx) => {
          await this.ownerScopeAllowInactive(tx, user, organizationId);
          const [row] = await tx.execute<{ result: UndoGroupResult }>(sql`
            SELECT private.undo_member_import_group(
              ${organizationId}::uuid, ${draftId}::uuid, ${after}::integer
            ) AS result
          `);
          const result = row?.result;
          if (!result || typeof result !== 'object') throw new CustomerDomainError('INTERNAL_ERROR');
          if (result.state === 'denied') throw new CustomerDomainError('FORBIDDEN');
          if (result.state === 'not_found') throw new CustomerDomainError('NOT_FOUND');
          if (result.state === 'running') throw new CustomerDomainError('BUSINESS_CONFLICT');
          if (result.state === 'continue') {
            if (typeof result.lastCode !== 'number') throw new CustomerDomainError('INTERNAL_ERROR');
            return { kind: 'continue', after: result.lastCode };
          }
          if (result.state === 'inactive' || result.state === 'expired') {
            if (iteration > 0) {
              const snapshot = await this.loadResultSnapshot(tx, organizationId, draftId);
              if (snapshot && snapshot.draft.undoState === 'started') {
                return { kind: 'result', result: this.toImportResult(snapshot.draft, snapshot.freePlaces) };
              }
            }
            throw new CustomerDomainError(
              result.state === 'inactive' ? 'ORGANIZATION_NOT_ACTIVE' : 'IMPORT_UNDO_EXPIRED',
            );
          }
          if (result.state !== 'done') throw new CustomerDomainError('INTERNAL_ERROR');
          const snapshot = await this.loadResultSnapshot(tx, organizationId, draftId);
          if (!snapshot || !snapshot.draft.confirmedAt) {
            throw new CustomerDomainError('INTERNAL_ERROR');
          }
          const imported = this.toImportResult(snapshot.draft, snapshot.freePlaces);
          if (result.finished === true) {
            const removed = typeof result.removed === 'number' ? result.removed : imported.undo.removed;
            const kept = typeof result.kept === 'number' ? result.kept : imported.undo.kept;
            await recordAuditEvent(tx, {
              actorAuthUserId: user.id,
              eventType: 'member_import.undone',
              organizationId,
              resourceType: 'member_import',
              resourceId: draftId,
              metadata: { removed, kept },
              history: { category: 'member', siteId: snapshot.draft.siteId },
            });
            const removedLabel = `${removed} ${plural(removed, 'membre')} retiré${removed > 1 ? 's' : ''}`;
            const keptLabel = `${kept} conservé${kept > 1 ? 's' : ''}`;
            await addStaffNotification(tx, {
              organizationId,
              recipients: 'owners',
              siteId: snapshot.draft.siteId,
              eventKey: `member_import.undone:${draftId}`,
              message: `Import annulé : ${removedLabel}, ${keptLabel}.`,
              link: `/dashboard/members/import?organization=${organizationId}&result=${draftId}`,
            });
          }
          return { kind: 'result', result: imported };
        });
        if (outcome.kind === 'result') return outcome.result;
        after = outcome.after;
      }
      throw new CustomerDomainError('INTERNAL_ERROR');
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async downloadRefusedRowsCsv(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
  ): Promise<MemberImportRefusedCsv> {
    try {
      const outcome = await this.gate.withAllowedIdentityRead<TransactionOutcome<{ rows: RefusedImportRow[] }>>(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const draftId = uuid(rawDraftId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draft = await this.loadTransitionDraft(tx, scope.organizationId, draftId, false);
        if (!draft) {
          return { failure: await this.missingDraftFailure(tx, scope.organizationId, draftId) };
        }
        if ((draft.status !== 'importing' && draft.status !== 'imported') || !draft.confirmedAt) {
          return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        }
        if (draft.expired) return { failure: 'IMPORT_DRAFT_EXPIRED' };
        const rows = await tx.execute<RefusedImportRow>(sql`
          SELECT row_number AS "rowNumber", full_name AS "fullName", phone,
            unreadable_phone AS "unreadablePhone", email,
            unreadable_email AS "unreadableEmail", plan_name AS "planName",
            to_char(end_date, 'YYYY-MM-DD') AS "endDate",
            unreadable_end_date AS "unreadableEndDate",
            refusal_reason AS "refusalReason"
          FROM app.member_import_rows
          WHERE organization_id = ${scope.organizationId}::uuid AND draft_id = ${draftId}::uuid
            AND outcome = 'refused'
          ORDER BY row_number ASC
        `);
        if (rows.length === 0) return { failure: 'NOT_FOUND' };
        return { rows };
      });
      if ('failure' in outcome) throw new CustomerDomainError(outcome.failure);
      return {
        chunks: refusedRowsCsvChunks(outcome.rows),
        filename: 'lignes-refusees-import-membres.csv',
        contentType: 'text/csv; charset=utf-8',
      };
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async createDraft(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawSiteId: unknown,
    rawSheet: unknown,
    rawMapping: unknown,
    request: Pick<Request, 'headers'> & AsyncIterable<unknown>,
  ): Promise<ImportDraftCreated> {
    try {
      const organizationId = organizationHeader(rawOrganizationId);
      const siteId = uuid(rawSiteId);
      const requestedSheet = parseOptionalSheet(rawSheet);
      await this.gate.withAllowedIdentityRead(user, async (tx) => {
        const scope = await this.ownerScope(tx, user, organizationId);
        await this.assertSite(tx, scope.organizationId, siteId);
      });
      const upload = await readImportUpload(request);
      const parsed = readSpreadsheet(upload.bytes, {
        filename: upload.filename,
        sheet: requestedSheet,
      });
      const mapping = parseDraftMapping(rawMapping, parsed.headers.length)
        ?? suggestColumnMapping(parsed.headers);
      assertNameMapping(mapping);
      const rows: InsertRow[] = parsed.rows.map((row) => {
        const normalized = normalizeDraftRow(row, mapping);
        const errorCodes = mergeCellErrors(normalized.errors, normalized.normalized);
        const bounded = boundedRowValues(normalized.normalized);
        return {
          row_number: normalized.rowNumber,
          full_name: bounded.fullName,
          phone: normalized.normalized.phone,
          unreadable_phone: normalized.unreadable.phone,
          email: normalized.normalized.email,
          unreadable_email: normalized.unreadable.email,
          plan_name: bounded.planName,
          end_date: normalized.normalized.endDate,
          unreadable_end_date: normalized.unreadable.endDate,
          state: errorCodes.length > 0 ? 'error' : 'ready',
          error_codes: errorCodes,
        };
      });
      return await this.gate.withAllowedIdentityWrite<ImportDraftCreated>(user, async (tx) => {
        const scope = await this.ownerScope(tx, user, organizationId);
        await this.assertSite(tx, scope.organizationId, siteId);
        await this.purgeExpired(tx, scope.organizationId);
        const [draft] = await tx.execute<{ id: string }>(sql`
          INSERT INTO app.member_import_drafts (
            organization_id, site_id, created_by_auth_user_id, total_rows, expires_at
          ) VALUES (
            ${scope.organizationId}::uuid, ${siteId}::uuid, ${user.id}::uuid,
            ${rows.length}, now() + interval '1 day'
          )
          RETURNING id
        `);
        if (!draft) throw new CustomerDomainError('INTERNAL_ERROR');
        await this.insertRows(tx, scope.organizationId, draft.id, rows);
        await this.refreshRows(tx, scope.organizationId, draft.id);
        const freePlaces = await this.loadFreePlaces(tx, scope.organizationId);
        const counts = await this.loadCounts(tx, scope.organizationId, draft.id);
        const allReadySelected = freePlaces.freePlaces === null || counts.ready <= freePlaces.freePlaces;
        if (allReadySelected && counts.ready > 0) {
          await tx.execute(sql`
            UPDATE app.member_import_rows
            SET selected = true, updated_at = now()
            WHERE organization_id = ${scope.organizationId}::uuid
              AND draft_id = ${draft.id}::uuid
              AND state = 'ready'
          `);
        }
        const summary = await this.loadSummary(tx, scope.organizationId, draft.id);
        if (!summary) throw new CustomerDomainError('INTERNAL_ERROR');
        return { ...summary, freePlaces, allReadySelected };
      });
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async listDrafts(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawPage: unknown,
    rawPageSize: unknown,
  ): Promise<ImportDraftList> {
    try {
      return await this.gate.withAllowedIdentityRead(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const { page, pageSize } = parseDraftPageQuery(rawPage, rawPageSize, 25, LIST_MAX_PAGE_SIZE);
        const [totalRow] = await tx.execute<{ total: number }>(sql`
          SELECT count(*)::int AS total
          FROM app.member_import_drafts
          WHERE organization_id = ${scope.organizationId}::uuid
            AND status = 'draft'
            AND expires_at > now()
        `);
        const rows = await tx.execute<DraftRecord & CountsRow>(sql`
          SELECT draft.id, draft.site_id AS "siteId", site.name AS "siteName", draft.status,
            draft.total_rows AS "totalRows", draft.saved_on_purpose AS "savedOnPurpose",
            to_char(draft.expires_at AT TIME ZONE 'UTC', ${ISO_UTC}) AS "expiresAt",
            to_char(draft.created_at AT TIME ZONE 'UTC', ${ISO_UTC}) AS "createdAt",
            to_char(draft.updated_at AT TIME ZONE 'UTC', ${ISO_UTC}) AS "updatedAt",
            false AS expired,
            counts.total, counts.ready, counts.duplicate, counts.error, counts.skipped,
            counts.corrected, counts.selected
          FROM app.member_import_drafts draft
          JOIN app.sites site ON site.organization_id = draft.organization_id AND site.id = draft.site_id
          CROSS JOIN LATERAL (
            SELECT count(*)::int AS total,
              count(*) FILTER (WHERE row.state = 'ready')::int AS ready,
              count(*) FILTER (WHERE row.state = 'duplicate')::int AS duplicate,
              count(*) FILTER (WHERE row.state = 'error')::int AS error,
              count(*) FILTER (WHERE row.state = 'skipped')::int AS skipped,
              count(*) FILTER (WHERE row.was_corrected)::int AS corrected,
              count(*) FILTER (WHERE row.selected)::int AS selected
            FROM app.member_import_rows row
            WHERE row.organization_id = draft.organization_id AND row.draft_id = draft.id
          ) AS counts
          WHERE draft.organization_id = ${scope.organizationId}::uuid
            AND draft.status = 'draft'
            AND draft.expires_at > now()
          ORDER BY draft.updated_at DESC, draft.id DESC
          LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
        `);
        const total = totalRow?.total ?? 0;
        return {
          items: rows.map((row) => toSummary(row, {
            total: row.total,
            ready: row.ready,
            duplicate: row.duplicate,
            error: row.error,
            skipped: row.skipped,
            corrected: row.corrected,
            selected: row.selected,
          })),
          page,
          pageSize,
          total,
          hasMore: page * pageSize < total,
        };
      });
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async getDraft(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
    rawStatus: unknown,
    rawPage: unknown,
    rawPageSize: unknown,
  ): Promise<ImportDraftDetail> {
    try {
      const outcome = await this.gate.withAllowedIdentityRead<TransactionOutcome<ImportDraftDetail>>(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draftId = uuid(rawDraftId);
        const filter = parseDraftRowFilter(rawStatus);
        const { page, pageSize } = parseDraftPageQuery(rawPage, rawPageSize);
        const draft = await this.loadDraft(tx, scope.organizationId, draftId, false);
        if (!draft) {
          return { failure: await this.missingDraftFailure(tx, scope.organizationId, draftId) };
        }
        if (draft.status !== 'draft') {
          return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        }
        if (draft.expired) {
          return { failure: 'IMPORT_DRAFT_EXPIRED' };
        }
        const counts = await this.loadCounts(tx, scope.organizationId, draftId);
        const freePlaces = await this.loadFreePlaces(tx, scope.organizationId);
        const totalFiltered = filter ? counts[filter] : counts.total;
        const rows = await tx.execute<RowRecord>(sql`
          SELECT row_number AS "rowNumber", full_name AS "fullName", phone,
            unreadable_phone AS "unreadablePhone", email,
            unreadable_email AS "unreadableEmail", plan_name AS "planName",
            to_char(end_date, 'YYYY-MM-DD') AS "endDate", unreadable_end_date AS "unreadableEndDate",
            state, error_codes AS "errorCodes", duplicate_matches AS "duplicateMatches",
            selected, was_corrected AS "wasCorrected"
          FROM app.member_import_rows
          WHERE organization_id = ${scope.organizationId}::uuid AND draft_id = ${draftId}::uuid
            ${filter ? sql`AND state = ${filter}` : sql``}
          ORDER BY row_number ASC
          LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
        `);
        const pageResult: ImportDraftPage = {
          items: rows.map((row) => toDraftRow(row)),
          page,
          pageSize,
          totalFiltered,
          totalPages: Math.ceil(totalFiltered / pageSize),
          hasMore: page * pageSize < totalFiltered,
        };
        const selectedRows = await tx.execute<{ rowNumber: number }>(sql`
          SELECT row_number AS "rowNumber"
          FROM app.member_import_rows
          WHERE organization_id = ${scope.organizationId}::uuid
            AND draft_id = ${draftId}::uuid
            AND selected
          ORDER BY row_number ASC
        `);
        return {
          ...toSummary(draft, counts),
          freePlaces,
          selectedRowNumbers: selectedRows.map((row) => row.rowNumber),
          rows: pageResult,
        };
      });
      if ('failure' in outcome) throw new CustomerDomainError(outcome.failure);
      return outcome;
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  private async updateDraftTimestamp(tx: DatabaseTransaction, organizationId: string, draftId: string): Promise<void> {
    await tx.execute(sql`
      UPDATE app.member_import_drafts
      SET updated_at = now()
      WHERE organization_id = ${organizationId}::uuid AND id = ${draftId}::uuid AND status = 'draft'
    `);
  }

  private async loadAffectedRows(
    tx: DatabaseTransaction,
    organizationId: string,
    draftId: string,
    ids: readonly string[],
  ): Promise<ImportDraftRow[]> {
    if (ids.length === 0) return [];
    const rows = await tx.execute<RowRecord>(sql`
      SELECT row_number AS "rowNumber", full_name AS "fullName", phone,
        unreadable_phone AS "unreadablePhone", email,
        unreadable_email AS "unreadableEmail", plan_name AS "planName",
        to_char(end_date, 'YYYY-MM-DD') AS "endDate", unreadable_end_date AS "unreadableEndDate",
        state, error_codes AS "errorCodes", duplicate_matches AS "duplicateMatches",
        selected, was_corrected AS "wasCorrected"
      FROM app.member_import_rows
      WHERE organization_id = ${organizationId}::uuid AND draft_id = ${draftId}::uuid
        AND id = ANY (${uuidArray(ids)})
      ORDER BY row_number ASC
    `);
    return rows.map((row) => toDraftRow(row));
  }

  async patchRow(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
    rawRowNumber: unknown,
    body: unknown,
  ): Promise<ImportDraftRowPatchResult> {
    try {
      const outcome = await this.gate.withAllowedIdentityWrite<TransactionOutcome<ImportDraftRowPatchResult>>(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draftId = uuid(rawDraftId);
        const rowNumber = parseRowNumber(rawRowNumber);
        const patch = parseDraftRowPatch(body);
        const draft = await this.loadDraft(tx, scope.organizationId, draftId, true);
        if (!draft) {
          return { failure: await this.missingDraftFailure(tx, scope.organizationId, draftId) };
        }
        if (draft.status !== 'draft') {
          return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        }
        if (draft.expired) {
          return { failure: await this.expireDraft(tx, scope.organizationId, draftId) };
        }
        const [existing] = await tx.execute<RowRecord>(sql`
          SELECT id, row_number AS "rowNumber", full_name AS "fullName", phone,
            unreadable_phone AS "unreadablePhone", email,
            unreadable_email AS "unreadableEmail", plan_name AS "planName",
            to_char(end_date, 'YYYY-MM-DD') AS "endDate", unreadable_end_date AS "unreadableEndDate",
            state, error_codes AS "errorCodes", duplicate_matches AS "duplicateMatches",
            selected, was_corrected AS "wasCorrected", name_key AS "nameKey"
          FROM app.member_import_rows
          WHERE organization_id = ${scope.organizationId}::uuid
            AND draft_id = ${draftId}::uuid AND row_number = ${rowNumber}
          FOR UPDATE
        `);
        if (!existing) return { failure: 'NOT_FOUND' };
        let nextFullName = existing.fullName;
        let nextPhone = existing.phone;
        let nextUnreadablePhone = existing.unreadablePhone;
        let nextEmail = existing.email;
        let nextUnreadableEmail = existing.unreadableEmail;
        let nextPlanName = existing.planName;
        let nextEndDate = existing.endDate;
        let nextUnreadableEndDate = existing.unreadableEndDate;
        let nextErrors = rowErrors(existing.errorCodes);
        let nextState: MemberImportRowState = existing.state;
        let wasCorrected = existing.wasCorrected;
        let selected = existing.selected;
        if (patch.skipped === true) {
          nextState = 'skipped';
          selected = false;
        } else if (patch.skipped === false) {
          nextState = nextErrors.length > 0 ? 'error' : 'ready';
          selected = false;
        } else {
          const correctedFields = new Set<ImportTargetField>();
          if (Object.hasOwn(patch, 'fullName')) {
            nextFullName = patch.fullName ?? null;
            correctedFields.add('fullName');
          }
          if (Object.hasOwn(patch, 'phone')) {
            nextPhone = patch.phone ?? null;
            nextUnreadablePhone = null;
            correctedFields.add('phone');
          }
          if (Object.hasOwn(patch, 'email')) {
            nextEmail = patch.email ?? null;
            nextUnreadableEmail = null;
            correctedFields.add('email');
          }
          if (Object.hasOwn(patch, 'planName')) {
            nextPlanName = patch.planName ?? null;
            correctedFields.add('planName');
          }
          if (Object.hasOwn(patch, 'endDate')) {
            nextEndDate = patch.endDate ?? null;
            nextUnreadableEndDate = null;
            correctedFields.add('endDate');
          }
          nextErrors = nextErrors.filter((error) => !correctedFields.has(error.field));
          if (correctedFields.has('fullName')) {
            if (!nextFullName || nextFullName.trim().length === 0) {
              nextErrors.push({ field: 'fullName', code: 'NAME_REQUIRED' });
            } else if (nextFullName.length > 200) {
              nextErrors.push({ field: 'fullName', code: 'NAME_TOO_LONG' });
            }
          }
          if (correctedFields.has('planName') && nextPlanName && nextPlanName.length > 150) {
            nextErrors.push({ field: 'planName', code: 'PLAN_NAME_TOO_LONG' });
          }
          nextErrors = nextErrors.filter((error) => error.code !== 'PLAN_REQUIRED');
          if (nextEndDate) {
            const matches = await tx.execute(sql`
              SELECT 1 FROM app.membership_plans p
              WHERE p.organization_id = ${scope.organizationId}::uuid AND p.is_active
                AND lower(btrim(p.name)) = lower(btrim(${nextPlanName}::text))
              LIMIT 2
            `);
            if (matches.length !== 1) nextErrors.push({ field: 'planName', code: 'PLAN_REQUIRED' });
          }
          const wasSkipped = existing.state === 'skipped';
          nextState = wasSkipped ? 'skipped' : nextErrors.length > 0 ? 'error' : 'ready';
          if (nextState !== 'ready') selected = false;
          wasCorrected = true;
        }
        const [updated] = await tx.execute<{ phone: string | null; nameKey: string | null }>(sql`
          UPDATE app.member_import_rows
          SET full_name = ${nextFullName}, phone = ${nextPhone},
            unreadable_phone = ${nextUnreadablePhone}, email = ${nextEmail},
            unreadable_email = ${nextUnreadableEmail}, plan_name = ${nextPlanName},
            end_date = ${nextEndDate}::date, unreadable_end_date = ${nextUnreadableEndDate},
            state = ${nextState}, error_codes = ${JSON.stringify(nextErrors)}::jsonb,
            selected = ${selected}, was_corrected = ${wasCorrected}, updated_at = now()
          WHERE organization_id = ${scope.organizationId}::uuid
            AND draft_id = ${draftId}::uuid AND row_number = ${rowNumber}
          RETURNING phone, name_key AS "nameKey"
        `);
        if (!updated) throw new CustomerDomainError('INTERNAL_ERROR');
        const oldPhone = existing.phone;
        const oldNameKey = existing.nameKey ?? null;
        const affected = await tx.execute<{
          id: string;
          rowNumber: number;
          state: MemberImportRowState;
          selected: boolean;
          duplicateMatches: unknown;
        }>(sql`
          SELECT id, row_number AS "rowNumber", state, selected, duplicate_matches AS "duplicateMatches"
          FROM app.member_import_rows
          WHERE organization_id = ${scope.organizationId}::uuid AND draft_id = ${draftId}::uuid
            AND (
              row_number = ${rowNumber}
              OR (${oldPhone}::text IS NOT NULL AND phone = ${oldPhone}::text)
              OR (
                ${oldNameKey}::text IS NOT NULL AND name_key IS NOT NULL
                AND name_key = ${oldNameKey}::text
              )
              OR (${updated.phone}::text IS NOT NULL AND phone = ${updated.phone}::text)
              OR (
                ${updated.nameKey}::text IS NOT NULL AND name_key IS NOT NULL
                AND name_key = ${updated.nameKey}::text
              )
            )
        `);
        const oldStates = new Map<number, MemberImportRowState>();
        for (const entry of affected) oldStates.set(entry.rowNumber, entry.state);
        oldStates.set(rowNumber, existing.state);
        const previousRows = new Map(affected.map((entry) => [entry.rowNumber, entry]));
        const affectedIds = affected.map((row) => row.id);
        await this.refreshRows(tx, scope.organizationId, draftId, affectedIds);
        await this.updateDraftTimestamp(tx, scope.organizationId, draftId);
        let affectedRows = await this.loadAffectedRows(tx, scope.organizationId, draftId, affectedIds);
        const newlyReady = affectedRows.filter((row) =>
          oldStates.get(row.rowNumber) !== 'ready' && row.state === 'ready' && !row.selected);
        let counts = await this.loadCounts(tx, scope.organizationId, draftId);
        const freePlaces = await this.loadFreePlaces(tx, scope.organizationId);
        const capacity = freePlaces.freePlaces === null
          ? newlyReady.length
          : Math.max(0, freePlaces.freePlaces - counts.selected);
        const autoSelected = newlyReady.slice(0, capacity);
        if (autoSelected.length > 0) {
          await tx.execute(sql`
            UPDATE app.member_import_rows
            SET selected = true, updated_at = now()
            WHERE organization_id = ${scope.organizationId}::uuid
              AND draft_id = ${draftId}::uuid
              AND row_number = ANY (${intArray(autoSelected.map((row) => row.rowNumber))})
              AND state = 'ready'
          `);
          affectedRows = await this.loadAffectedRows(tx, scope.organizationId, draftId, affectedIds);
          counts = await this.loadCounts(tx, scope.organizationId, draftId);
        }
        const row = affectedRows.find((entry) => entry.rowNumber === rowNumber);
        if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
        return {
          row,
          affected: affectedRows.filter((entry) => {
            const previous = previousRows.get(entry.rowNumber);
            return entry.rowNumber === rowNumber || !previous
              || previous.state !== entry.state || previous.selected !== entry.selected
              || JSON.stringify(duplicateMatches(previous.duplicateMatches)) !== JSON.stringify(entry.duplicateMatches);
          }),
          counts,
          freePlaces,
          newlyReadyUnselected: newlyReady.slice(capacity).map((entry) => entry.rowNumber),
        };
      });
      if ('failure' in outcome) throw new CustomerDomainError(outcome.failure);
      return outcome;
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async updateSelection(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
    body: unknown,
  ): Promise<ImportDraftSelectionResult> {
    try {
      const outcome = await this.gate.withAllowedIdentityWrite<TransactionOutcome<ImportDraftSelectionResult>>(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draftId = uuid(rawDraftId);
        const selection = parseSelectionBody(body);
        const draft = await this.loadDraft(tx, scope.organizationId, draftId, true);
        if (!draft) {
          return { failure: await this.missingDraftFailure(tx, scope.organizationId, draftId) };
        }
        if (draft.status !== 'draft') {
          return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        }
        if (draft.expired) {
          return { failure: await this.expireDraft(tx, scope.organizationId, draftId) };
        }
        const freePlaces = await this.loadFreePlaces(tx, scope.organizationId);
        let selectedRowNumbers: number[];
        if (selection.kind === 'selectFirstReady') {
          const targets = await tx.execute<{ id: string; rowNumber: number }>(sql`
            SELECT id, row_number AS "rowNumber"
            FROM app.member_import_rows
            WHERE organization_id = ${scope.organizationId}::uuid
              AND draft_id = ${draftId}::uuid
              AND state = 'ready'
            ORDER BY row_number ASC
            ${freePlaces.freePlaces === null ? sql`` : sql`LIMIT ${freePlaces.freePlaces}`}
          `);
          const targetIds = targets.map((row) => row.id);
          const targetSelection = uuidArray(targetIds);
          await tx.execute(sql`
            UPDATE app.member_import_rows row
            SET selected = (row.id = ANY (${targetSelection})), updated_at = now()
            WHERE row.organization_id = ${scope.organizationId}::uuid
              AND row.draft_id = ${draftId}::uuid
              AND (row.selected OR row.id = ANY (${targetSelection}))
          `);
          selectedRowNumbers = targets.map((row) => row.rowNumber);
        } else {
          selectedRowNumbers = [...selection.selectedRowNumbers].sort((left, right) => left - right);
          if (selectedRowNumbers.length > 0) {
            const [ready] = await tx.execute<{ count: number }>(sql`
              SELECT count(*)::int AS count FROM app.member_import_rows
              WHERE organization_id = ${scope.organizationId}::uuid AND draft_id = ${draftId}::uuid
                AND row_number = ANY (${intArray(selectedRowNumbers)}) AND state = 'ready'
            `);
            if ((ready?.count ?? 0) !== selectedRowNumbers.length) invalidRequest();
          }
          if (freePlaces.freePlaces !== null && selectedRowNumbers.length > freePlaces.freePlaces) {
            throw new CustomerDomainError(SELECTION_LIMIT_CODE);
          }
          const selectionArray = intArray(selectedRowNumbers);
          await tx.execute(sql`
            UPDATE app.member_import_rows row
            SET selected = (row.row_number = ANY (${selectionArray})), updated_at = now()
            WHERE row.organization_id = ${scope.organizationId}::uuid
              AND row.draft_id = ${draftId}::uuid
              AND (row.selected OR row.row_number = ANY (${selectionArray}))
          `);
        }
        await this.updateDraftTimestamp(tx, scope.organizationId, draftId);
        const counts = await this.loadCounts(tx, scope.organizationId, draftId);
        return { counts, freePlaces, selectedRowNumbers };
      });
      if ('failure' in outcome) throw new CustomerDomainError(outcome.failure);
      return outcome;
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async saveDraft(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
  ): Promise<ImportDraftSummary & { freePlaces: ImportDraftFreePlaces }> {
    try {
      const outcome = await this.gate.withAllowedIdentityWrite<TransactionOutcome<ImportDraftSummary & { freePlaces: ImportDraftFreePlaces }>>(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draftId = uuid(rawDraftId);
        const draft = await this.loadDraft(tx, scope.organizationId, draftId, true);
        if (!draft) {
          return { failure: await this.missingDraftFailure(tx, scope.organizationId, draftId) };
        }
        if (draft.status !== 'draft') {
          return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        }
        if (draft.expired) {
          return { failure: await this.expireDraft(tx, scope.organizationId, draftId) };
        }
        if (!draft.savedOnPurpose) {
          await tx.execute(sql`
            UPDATE app.member_import_drafts
            SET saved_on_purpose = true, expires_at = now() + interval '7 days', updated_at = now()
            WHERE organization_id = ${scope.organizationId}::uuid AND id = ${draftId}::uuid
          `);
        }
        const summary = await this.loadSummary(tx, scope.organizationId, draftId);
        if (!summary) throw new CustomerDomainError('INTERNAL_ERROR');
        const freePlaces = await this.loadFreePlaces(tx, scope.organizationId);
        return { ...summary, freePlaces };
      });
      if ('failure' in outcome) throw new CustomerDomainError(outcome.failure);
      return outcome;
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async cancelDraft(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
  ): Promise<ImportDraftCancelResult> {
    try {
      const outcome = await this.gate.withAllowedIdentityWrite<TransactionOutcome<ImportDraftCancelResult>>(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draftId = uuid(rawDraftId);
        const draft = await this.loadDraft(tx, scope.organizationId, draftId, true);
        if (!draft) {
          return { failure: await this.missingDraftFailure(tx, scope.organizationId, draftId) };
        }
        if (draft.status !== 'draft') {
          return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        }
        if (draft.expired) {
          return { failure: await this.expireDraft(tx, scope.organizationId, draftId) };
        }
        const counts = await this.loadCounts(tx, scope.organizationId, draftId);
        const [deleted] = await tx.execute<{ id: string }>(sql`
          DELETE FROM app.member_import_drafts
          WHERE organization_id = ${scope.organizationId}::uuid
            AND id = ${draftId}::uuid AND status = 'draft'
          RETURNING id
        `);
        if (!deleted) return { failure: 'IMPORT_DRAFT_NOT_EDITABLE' };
        await recordAuditEvent(tx, {
          actorAuthUserId: user.id,
          eventType: 'member_import.cancelled',
          organizationId: scope.organizationId,
          resourceType: 'member_import',
          resourceId: draftId,
          metadata: {
            totalRows: counts.total,
            readyRows: counts.ready,
            duplicateRows: counts.duplicate,
            errorRows: counts.error,
            skippedRows: counts.skipped,
            correctedRows: counts.corrected,
          },
          history: { category: 'member', siteId: draft.siteId },
        });
        return { draftId, counts };
      });
      if ('failure' in outcome) throw new CustomerDomainError(outcome.failure);
      return outcome;
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async claimForImport(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
  ): Promise<DraftClaimOutcome> {
    try {
      return await this.gate.withAllowedIdentityWrite(user, async (tx) => {
        const organizationId = organizationHeader(rawOrganizationId);
        const scope = await this.ownerScope(tx, user, organizationId);
        const draftId = uuid(rawDraftId);
        return claimDraftForImport(tx, scope.organizationId, draftId);
      });
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
