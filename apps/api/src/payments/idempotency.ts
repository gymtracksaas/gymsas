import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { historyWrites, singleStatement, type HistoryDetails } from '../admin-provisioning/admin-audit.service.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { auditEvents, idempotencyRequests } from '../database/schema/index.js';
import { conflict } from './calendar.js';

export type CommandIdentity = {
  organizationId: string;
  actorAuthUserId: string;
  operation: string;
  key: string;
};

export function payloadHash(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export type PreviousRequest = { resourceId: string; requestHash: string } | null;

export function previousRequestColumn(command: CommandIdentity) {
  return sql<PreviousRequest>`(
    SELECT jsonb_build_object('resourceId', ${idempotencyRequests.resourceId}, 'requestHash', ${idempotencyRequests.requestHash})
    FROM ${idempotencyRequests}
    WHERE ${commandMatches(command)}
  )`;
}

export function replayDecision(previous: PreviousRequest | undefined, payload: unknown): { resourceId?: string; hash: string } {
  const hash = payloadHash(payload);
  if (previous && previous.requestHash !== hash) conflict();
  return { resourceId: previous?.resourceId, hash };
}

export async function replay(
  tx: DatabaseTransaction,
  command: CommandIdentity,
  payload: unknown,
): Promise<{ resourceId?: string; hash: string }> {
  const [previous] = await tx
    .select({ resourceId: idempotencyRequests.resourceId, requestHash: idempotencyRequests.requestHash })
    .from(idempotencyRequests)
    .where(commandMatches(command));
  return replayDecision(previous, payload);
}

function commandMatches(command: CommandIdentity) {
  return and(
    eq(idempotencyRequests.organizationId, command.organizationId),
    eq(idempotencyRequests.actorAuthUserId, command.actorAuthUserId),
    eq(idempotencyRequests.operation, command.operation),
    eq(idempotencyRequests.idempotencyKey, command.key),
  );
}

export type CommandRecord = {
  command: CommandIdentity;
  hash: string;
  resourceType: string;
  resourceId: string;
  metadata?: Record<string, unknown>;
  history?: HistoryDetails;
};

export async function recordCommand(
  tx: DatabaseTransaction,
  command: CommandIdentity,
  hash: string,
  resourceType: string,
  resourceId: string,
): Promise<void> {
  await recordCommands(tx, [{ command, hash, resourceType, resourceId }]);
}

export async function recordCommands(tx: DatabaseTransaction, records: readonly CommandRecord[]): Promise<void> {
  const request = tx.insert(idempotencyRequests).values(records.map(({ command, hash, resourceType, resourceId }) => ({
    organizationId: command.organizationId,
    actorAuthUserId: command.actorAuthUserId,
    operation: command.operation,
    idempotencyKey: command.key,
    requestHash: hash,
    resourceType,
    resourceId,
  })));
  const events = records.map(({ command, resourceType, resourceId, metadata = {}, history }) => ({
    organizationId: command.organizationId,
    actorAuthUserId: command.actorAuthUserId,
    eventType: command.operation,
    resourceType,
    resourceId,
    metadata,
    history,
  }));
  const privateEvents = events.flatMap(({ history, ...event }) => (history ? [] : [event]));
  const historyEvents = events.flatMap(({ history, ...event }) => (history ? [{ ...event, history }] : []));
  await tx.execute(singleStatement([
    request.getSQL(),
    ...(privateEvents.length > 0 ? [tx.insert(auditEvents).values(privateEvents).getSQL()] : []),
    ...historyEvents.flatMap(historyWrites),
  ]));
}
