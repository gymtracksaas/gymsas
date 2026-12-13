import { provisioningOperations } from '../database/schema/provisioning-operations.schema.js';

export type ProvisioningOperationRow = Omit<typeof provisioningOperations.$inferSelect, 'manualOwnerName' | 'manualOwnerEmail'>;

const returningColumns = [
  'id',
  'applicationId',
  'claimedDecisionVersion',
  'organizationId',
  'reservedPrincipalId',
  'authUserId',
  'membershipId',
  'status',
  'stage',
  'attempt',
  'fence',
  'leaseExpiresAt',
  'heldAt',
  'failureCode',
  'credentialIntentStatus',
  'credentialIntentGeneration',
  'credentialIntentAt',
  'createdAt',
  'updatedAt',
] as const;

const uuidPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const maxIntegerValue = 2147483647;

function unexpectedRow(): Error {
  return new Error('Provisioning operation reservation returned an unexpected row');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireUuid(value: unknown): string {
  if (typeof value !== 'string' || !uuidPattern.test(value)) throw unexpectedRow();
  return value;
}

function nullableUuid(value: unknown): string | null {
  if (value === null) return null;
  return requireUuid(value);
}

function requireText(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw unexpectedRow();
  return value;
}

function nullableText(value: unknown): string | null {
  if (value === null) return null;
  return requireText(value);
}

function requireInteger(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 0 ||
    value > maxIntegerValue
  ) {
    throw unexpectedRow();
  }
  return value;
}

function requireTimestamp(value: unknown): Date {
  const date =
    value instanceof Date
      ? new Date(value.getTime())
      : typeof value === 'string'
        ? new Date(value)
        : null;
  if (date === null || !Number.isFinite(date.getTime())) throw unexpectedRow();
  return date;
}

function nullableTimestamp(value: unknown): Date | null {
  if (value === null) return null;
  return requireTimestamp(value);
}

export function parseProvisioningOperationReturningRow(
  rows: readonly unknown[],
): ProvisioningOperationRow {
  if (!Array.isArray(rows) || rows.length !== 1) throw unexpectedRow();
  const row: unknown = rows[0];
  if (!isRecord(row)) throw unexpectedRow();
  const keys = Object.keys(row);
  if (
    keys.length !== returningColumns.length ||
    returningColumns.some((column) => !keys.includes(column))
  ) {
    throw unexpectedRow();
  }
  return {
    id: requireUuid(row.id),
    applicationId: requireUuid(row.applicationId),
    claimedDecisionVersion: requireInteger(row.claimedDecisionVersion),
    organizationId: requireUuid(row.organizationId),
    reservedPrincipalId: requireUuid(row.reservedPrincipalId),
    authUserId: nullableUuid(row.authUserId),
    membershipId: nullableUuid(row.membershipId),
    status: requireText(row.status),
    stage: requireText(row.stage),
    attempt: requireInteger(row.attempt),
    fence: requireInteger(row.fence),
    leaseExpiresAt: nullableTimestamp(row.leaseExpiresAt),
    heldAt: nullableTimestamp(row.heldAt),
    failureCode: nullableText(row.failureCode),
    credentialIntentStatus: requireText(row.credentialIntentStatus),
    credentialIntentGeneration: requireInteger(row.credentialIntentGeneration),
    credentialIntentAt: nullableTimestamp(row.credentialIntentAt),
    createdAt: requireTimestamp(row.createdAt),
    updatedAt: requireTimestamp(row.updatedAt),
  };
}
