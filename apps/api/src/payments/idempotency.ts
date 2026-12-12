import { createHash } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { auditEvents, idempotencyRequests } from '../database/schema/index.js';
import { conflict } from './calendar.js';

export type CommandIdentity = {
  organizationId: string;
  actorAuthUserId: string;
  operation: string;
  key: string;
};

export async function replay(
  tx: DatabaseTransaction,
  command: CommandIdentity,
  payload: unknown,
): Promise<{ resourceId?: string; hash: string }> {
  // Payloads are normalized fixed-key objects produced by the HTTP validators.
  const hash = createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex');
  const [previous] = await tx
    .select()
    .from(idempotencyRequests)
    .where(
      and(
        eq(idempotencyRequests.organizationId, command.organizationId),
        eq(idempotencyRequests.actorAuthUserId, command.actorAuthUserId),
        eq(idempotencyRequests.operation, command.operation),
        eq(idempotencyRequests.idempotencyKey, command.key),
      ),
    );
  if (previous && previous.requestHash !== hash) conflict();
  return { resourceId: previous?.resourceId, hash };
}

export async function recordCommand(
  tx: DatabaseTransaction,
  command: CommandIdentity,
  hash: string,
  resourceType: string,
  resourceId: string,
): Promise<void> {
  const request = tx.insert(idempotencyRequests).values({
    organizationId: command.organizationId,
    actorAuthUserId: command.actorAuthUserId,
    operation: command.operation,
    idempotencyKey: command.key,
    requestHash: hash,
    resourceType,
    resourceId,
  });
  const audit = tx.insert(auditEvents).values({
    organizationId: command.organizationId,
    actorAuthUserId: command.actorAuthUserId,
    eventType: command.operation,
    resourceType,
    resourceId,
    metadata: {},
  });
  await tx.execute(sql`WITH recorded AS (${request.getSQL()}) ${audit.getSQL()}`);
}
