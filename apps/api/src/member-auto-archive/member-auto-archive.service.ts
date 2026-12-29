import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException } from '../auth/credential-gate.service.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { deferredInput, withCustomerRead, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { queryRecord, rawCustomerQuery } from '../customer-domain/validation/query.js';
import { date, UUID_PATTERN, uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { calendarAnniversary, casablancaMidnight, siteDate } from '../payments/calendar.js';

export type ArchiveUpcomingReason = 'coverage_ended' | 'never_subscribed' | 'returned' | 'kept';

export type ArchiveUpcomingItem = {
  memberId: string;
  fullName: string;
  memberCode: string;
  siteId: string;
  archiveOn: string;
  since: string;
  reason: ArchiveUpcomingReason;
};

export type ArchiveUpcomingResponse = {
  total: number;
  nextCursor: string | null;
  items: ArchiveUpcomingItem[];
};

export type ArchiveHistoryItem = {
  memberId: string;
  fullName: string;
  memberCode: string;
  siteId: string;
  archivedAt: string;
  stillArchived: boolean;
};

export type ArchiveHistoryResponse = {
  nextCursor: string | null;
  items: ArchiveHistoryItem[];
};

export type ArchiveKeepResponse = {
  memberId: string;
  keptUntil: string;
};

const defaultLimit = 25;
const maxLimit = 50;
const maxCursorLength = 200;
const reasons: readonly ArchiveUpcomingReason[] = ['coverage_ended', 'never_subscribed', 'returned', 'kept'];
const cursorPattern = /^[A-Za-z0-9_-]+$/;
const eventIdPattern = /^[1-9][0-9]{0,18}$/;
const cursorInstantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const maxBigInt = 9223372036854775807n;

function validCursorInstant(value: string) {
  if (!cursorInstantPattern.test(value)) return false;
  const millisecond = `${value.slice(0, 23)}Z`;
  const parsed = new Date(millisecond);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString() === millisecond;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUpcomingReason(value: unknown): value is ArchiveUpcomingReason {
  return typeof value === 'string' && reasons.some((reason) => reason === value);
}

function storedUuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) throw new Error('Invalid stored archive identifier');
  return value.toLowerCase();
}

function storedDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000')) {
    throw new Error('Invalid stored archive date');
  }
  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error('Invalid stored archive date');
  }
  return value;
}

function storedInstant(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) throw new Error('Invalid stored archive instant');
  const millisecond = `${value.slice(0, 23)}Z`;
  const parsed = new Date(millisecond);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== millisecond) {
    throw new Error('Invalid stored archive instant');
  }
  return value;
}

function enabled(config: ConfigService | undefined) {
  return config?.get<unknown>('AUTO_ARCHIVE_ENABLED') === 'true';
}

function pageLimit(value: string | undefined) {
  if (value === undefined) return defaultLimit;
  if (!/^[1-9][0-9]?$/.test(value)) invalidRequest();
  const limit = Number(value);
  if (limit < 1 || limit > maxLimit) invalidRequest();
  return limit;
}

function encodeCursor(payload: Record<string, string>): string {
  const cursor = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  if (cursor.length > maxCursorLength) throw new Error('Archive cursor exceeds bound');
  return cursor;
}

function decodeCursor(value: string | undefined, keys: readonly string[], kind: string): Record<string, string> | null {
  if (value === undefined) return null;
  if (value.length < 1 || value.length > maxCursorLength || !cursorPattern.test(value)) invalidRequest();
  let parsed: unknown = null;
  try {
    const encoded = Buffer.from(value, 'base64url');
    if (encoded.toString('base64url') !== value) invalidRequest();
    parsed = JSON.parse(encoded.toString('utf8'));
  } catch {
    invalidRequest();
  }
  if (!isRecord(parsed)) invalidRequest();
  const record = parsed;
  const actual = Object.keys(record).sort();
  const wanted = [...keys].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) invalidRequest();
  if (record.kind !== kind) invalidRequest();
  const result: Record<string, string> = {};
  for (const key of keys) {
    if (key === 'kind') continue;
    const entry = record[key];
    if (typeof entry !== 'string' || entry.length === 0) invalidRequest();
    result[key] = entry;
  }
  return result;
}

function upcomingInput(originalUrl: string) {
  const query = queryRecord(rawCustomerQuery(originalUrl), ['limit', 'after']);
  const limit = pageLimit(query.limit);
  const cursor = decodeCursor(query.after, ['kind', 'archiveOn', 'memberId'], 'upcoming');
  const after = cursor === null ? null : {
    archiveOn: date(cursor.archiveOn),
    memberId: uuid(cursor.memberId),
  };
  return {
    limit,
    afterAt: after === null ? null : casablancaMidnight(after.archiveOn),
    afterId: after === null ? null : after.memberId,
  };
}

function archivedInput(originalUrl: string) {
  const query = queryRecord(rawCustomerQuery(originalUrl), ['limit', 'after', 'date']);
  const limit = pageLimit(query.limit);
  const day = query.date === undefined ? null : date(query.date);
  const cursor = decodeCursor(query.after, ['kind', 'occurredAt', 'id'], 'archived');
  let afterAt: string | null = null;
  let afterId: string | null = null;
  if (cursor !== null) {
    if (!validCursorInstant(cursor.occurredAt)) invalidRequest();
    if (!eventIdPattern.test(cursor.id)) invalidRequest();
    if (BigInt(cursor.id) > maxBigInt) invalidRequest();
    afterAt = cursor.occurredAt;
    afterId = cursor.id;
  }
  return { limit, day, afterAt, afterId };
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function parseUpcoming(value: unknown): ArchiveUpcomingResponse {
  if (!isRecord(value)) throw new Error('Invalid upcoming archive page');
  const result = value;
  const state = result.state;
  if (state === 'denied') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  if (state !== 'ok') throw new Error('Invalid upcoming archive state');
  const total = result.total;
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0) {
    throw new Error('Invalid upcoming archive total');
  }
  const rawItems = result.items;
  const hasMore = result.hasMore;
  if (typeof hasMore !== 'boolean' || !isUnknownArray(rawItems)) {
    throw new Error('Invalid upcoming archive page');
  }
  const items = rawItems.map((entry): ArchiveUpcomingItem => {
    if (!isRecord(entry)) throw new Error('Invalid upcoming archive item');
    const item = entry;
    const memberId = storedUuid(item.memberId);
    const siteId = storedUuid(item.siteId);
    if (typeof item.fullName !== 'string' || typeof item.memberCode !== 'string') {
      throw new Error('Invalid upcoming archive member');
    }
    const reason = item.reason;
    if (!isUpcomingReason(reason)) throw new Error('Invalid upcoming archive reason');
    return {
      memberId,
      fullName: item.fullName,
      memberCode: item.memberCode,
      siteId,
      archiveOn: storedDate(item.archiveOn),
      since: storedDate(item.since),
      reason,
    };
  });
  const last = items.at(-1);
  return {
    total,
    nextCursor: hasMore && last
      ? encodeCursor({ kind: 'upcoming', archiveOn: last.archiveOn, memberId: last.memberId })
      : null,
    items,
  };
}

type ArchivedRow = {
  memberId: string;
  fullName: string;
  memberCode: string;
  siteId: string;
  archivedAt: string;
  cursorAt: string;
  eventId: string;
  stillArchived: boolean;
};

function parseKeep(value: unknown): { state: string; keptOn: string | null } {
  if (!isRecord(value)) throw new Error('Invalid archive keep result');
  const result = value;
  const state = result.state;
  if (typeof state !== 'string') throw new Error('Invalid archive keep state');
  const keptOn = result.keptOn === null || result.keptOn === undefined ? null : storedDate(result.keptOn);
  return { state, keptOn };
}

function parseArchivedRow(row: ArchivedRow): ArchiveHistoryItem {
  if (typeof row.fullName !== 'string' || typeof row.memberCode !== 'string' || typeof row.stillArchived !== 'boolean') {
    throw new Error('Invalid archived member row');
  }
  const archivedAt = storedInstant(row.archivedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  if (!/^[1-9][0-9]{0,18}$/.test(row.eventId) || BigInt(row.eventId) > maxBigInt) {
    throw new Error('Invalid archived event identifier');
  }
  return {
    memberId: storedUuid(row.memberId),
    fullName: row.fullName,
    memberCode: row.memberCode,
    siteId: storedUuid(row.siteId),
    archivedAt,
    stillArchived: row.stillArchived,
  };
}

@Injectable()
export class MemberAutoArchiveService {
  constructor(
    private readonly database: DatabaseService,
    @Optional() private readonly config?: ConfigService,
  ) {}

  async upcoming(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    originalUrl: string,
    budget?: IdentityReadBudget,
  ): Promise<ArchiveUpcomingResponse> {
    if (!enabled(this.config)) throw new CustomerDomainError('NOT_FOUND');
    const input = upcomingInput(originalUrl);
    try {
      return await withCustomerRead(this.database, user, {
        organizationHeader,
        resource: 'members',
      }, async (tx, scope) => {
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        await reserveReadStatement(tx, budget);
        const [row] = await tx.execute<{ result: unknown }>(sql`
          SELECT private.member_auto_archive_upcoming(
            ${scope.organizationId}::uuid,
            ${input.limit}::integer,
            ${input.afterAt}::timestamptz,
            ${input.afterId}::uuid
          ) AS result
        `);
        return parseUpcoming(row?.result);
      }, undefined, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async archived(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    originalUrl: string,
    budget?: IdentityReadBudget,
  ): Promise<ArchiveHistoryResponse> {
    if (!enabled(this.config)) throw new CustomerDomainError('NOT_FOUND');
    const input = archivedInput(originalUrl);
    try {
      return await withCustomerRead(this.database, user, {
        organizationHeader,
        resource: 'members',
      }, async (tx, scope) => {
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        await reserveReadStatement(tx, budget);
        const rows = await tx.execute<ArchivedRow>(sql`
          SELECT
            e.customer_id AS "memberId",
            c.full_name AS "fullName",
            c.member_code::text AS "memberCode",
            c.site_id AS "siteId",
            to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "archivedAt",
            to_char(e.occurred_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "cursorAt",
            e.id::text AS "eventId",
            c.archived_at IS NOT NULL AS "stillArchived"
          FROM app.member_archive_events e
          JOIN app.customers c
            ON c.organization_id = e.organization_id
           AND c.id = e.customer_id
          WHERE e.organization_id = ${scope.organizationId}::uuid
            AND e.origin = 'automatic'
            AND (
              ${input.day}::date IS NULL
              OR (
                e.occurred_at >= (${input.day}::date::timestamp AT TIME ZONE 'Africa/Casablanca')
                AND e.occurred_at < ((${input.day}::date + 1)::timestamp AT TIME ZONE 'Africa/Casablanca')
              )
            )
            AND (
              ${input.afterAt}::timestamptz IS NULL
              OR (e.occurred_at, e.id) < (${input.afterAt}::timestamptz, ${input.afterId}::bigint)
            )
          ORDER BY e.occurred_at DESC, e.id DESC
          LIMIT ${input.limit + 1}
        `);
        const hasMore = rows.length > input.limit;
        const kept = rows.slice(0, input.limit);
        const last = kept.at(-1);
        if (last !== undefined && !validCursorInstant(last.cursorAt)) {
          throw new Error('Invalid stored archive instant');
        }
        return {
          nextCursor: hasMore && last
            ? encodeCursor({ kind: 'archived', occurredAt: last.cursorAt, id: last.eventId })
            : null,
          items: kept.map(parseArchivedRow),
        };
      }, undefined, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async keep(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawMemberId: unknown,
    body: unknown,
  ): Promise<ArchiveKeepResponse> {
    if (!enabled(this.config)) throw new CustomerDomainError('NOT_FOUND');
    const deferred = deferredInput(() => {
      bodyRecord(body, []);
      return { memberId: uuid(rawMemberId) };
    });
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader,
        resource: 'members',
      }, async (tx, scope) => {
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        const { memberId } = deferred.value();
        const keptUntil = calendarAnniversary(siteDate(new Date(), 'Africa/Casablanca'), 6);
        const [row] = await tx.execute<{ result: unknown }>(sql`
          SELECT private.keep_member_from_auto_archive(
            ${scope.organizationId}::uuid,
            ${memberId}::uuid,
            ${keptUntil}::date
          ) AS result
        `);
        const result = parseKeep(row?.result);
        if (result.state === 'kept' || result.state === 'unchanged') {
          return { memberId, keptUntil };
        }
        if (result.state === 'stale') throw new CustomerDomainError('BUSINESS_CONFLICT');
        if (result.state === 'not_found') throw new CustomerDomainError('NOT_FOUND');
        if (result.state === 'denied') throw new CustomerDomainError('FORBIDDEN');
        if (result.state === 'inactive') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        throw new CustomerDomainError('INTERNAL_ERROR');
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
