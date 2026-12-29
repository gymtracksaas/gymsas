import { Injectable } from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  assertCustomerCoGrant,
  assertCustomerPermission,
  deferredInput,
  resolveScope,
  withCustomerWrite,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import {
  messageTextLanguages,
  messageTextMessages,
  organizationMessageTexts,
} from '../database/schema/organization-message-texts.schema.js';
import {
  deadlineMemberPermission,
  deadlinePermission,
} from '../membership-deadlines/membership-deadlines.service.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import { messageTextInput, messageTextTarget, type MessageText } from './message-text.js';

const MAX_TEXTS = messageTextMessages.length * messageTextLanguages.length;

const textColumns = {
  message: organizationMessageTexts.message,
  language: organizationMessageTexts.language,
  body: organizationMessageTexts.body,
  closing: organizationMessageTexts.closing,
};

async function recordTextChange(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  actorAuthUserId: string,
  eventType: 'settings.message_text_updated' | 'settings.message_text_restored',
  { message, language }: Pick<MessageText, 'message' | 'language'>,
): Promise<void> {
  await recordAuditEvent(tx, {
    actorAuthUserId,
    eventType,
    organizationId: scope.organizationId,
    resourceType: 'message_texts',
    resourceId: scope.organizationId,
    metadata: { message, language },
    history: { category: 'settings' },
  });
}

@Injectable()
export class MessageTextsService {
  constructor(
    private readonly database: DatabaseService,
    private readonly credentialGate: CredentialGateService,
    private readonly rbacRollout: RbacRolloutState,
  ) {}

  async list(
    user: AuthenticatedUser,
    input: () => { organizationId: string; includeClosure: boolean },
    budget: IdentityReadBudget,
  ): Promise<{ items: MessageText[] }> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, includeClosure } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, deadlinePermission, false, this.rbacRollout);
        assertCustomerCoGrant(scope, deadlineMemberPermission, this.rbacRollout);
        await reserveReadStatement(tx, budget);
        const items = await runObservedDatabaseTransaction('message_texts_read', async () => tx
          .select(textColumns)
          .from(organizationMessageTexts)
          .where(and(
            eq(organizationMessageTexts.organizationId, scope.organizationId),
            includeClosure ? undefined : ne(organizationMessageTexts.message, 'closure'),
          ))
          .orderBy(asc(organizationMessageTexts.message), asc(organizationMessageTexts.language))
          .limit(MAX_TEXTS));
        return { items };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  save(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    message: unknown,
    language: unknown,
    body: unknown,
  ): Promise<MessageText> {
    const deferred = deferredInput(() => messageTextInput(message, language, body));
    return this.write(user, organizationHeader, deferred.validate, async (tx, scope) => {
      const text = deferred.value();
      const changed = await runObservedDatabaseTransaction('message_text_save', async () => tx.execute(sql`
        INSERT INTO app.organization_message_texts AS saved (organization_id, message, language, body, closing)
        VALUES (${scope.organizationId}, ${text.message}, ${text.language}, ${text.body}, ${text.closing})
        ON CONFLICT (organization_id, message, language) DO UPDATE SET
          body = excluded.body, closing = excluded.closing, updated_at = now()
        WHERE (saved.body, saved.closing) IS DISTINCT FROM (excluded.body, excluded.closing)
        RETURNING saved.message
      `));
      if (changed.length > 0) await recordTextChange(tx, scope, user.id, 'settings.message_text_updated', text);
      return text;
    });
  }

  restore(user: AuthenticatedUser, organizationHeader: unknown, message: unknown, language: unknown): Promise<void> {
    const deferred = deferredInput(() => messageTextTarget(message, language));
    return this.write(user, organizationHeader, deferred.validate, async (tx, scope) => {
      const target = deferred.value();
      const removed = await runObservedDatabaseTransaction('message_text_restore', async () => tx
        .delete(organizationMessageTexts)
        .where(and(
          eq(organizationMessageTexts.organizationId, scope.organizationId),
          eq(organizationMessageTexts.message, target.message),
          eq(organizationMessageTexts.language, target.language),
        ))
        .returning({ message: organizationMessageTexts.message }));
      if (removed.length > 0) await recordTextChange(tx, scope, user.id, 'settings.message_text_restored', target);
    });
  }

  private async write<T>(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    validate: () => void,
    work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
  ): Promise<T> {
    try {
      return await withCustomerWrite(
        this.database, user, { organizationHeader, resource: 'membership-deadlines' }, work, validate,
      );
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
