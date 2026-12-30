import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import type { Request } from 'express';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { adminActorLabel } from '../gym-subscriptions/gym-subscription-payments.js';
import { resolveGymtrackSupportWhatsapp } from '../mail/gymtrack-contact.js';
import { addStaffNotification } from '../notifications/notification-items.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import type { ImportDraftRowError } from './draft-contracts.js';
import { parseOptionalSheet, readImportRows, type ImportFileColumn, type ImportFileRow } from './import-rows.js';

type PreparedCounts = { total: number; ready: number; duplicate: number; error: number };

type PreparedOutcome =
  | { state: 'not_found' | 'inactive' | 'waiting' }
  | {
    state: 'prepared';
    id: string;
    expiresAt: string;
    lastDay: string;
    counts: PreparedCounts;
    freePlaces: number | null;
    errors: { rowNumber: number; codes: ImportDraftRowError[] }[];
  };

export type PreparedImportCheck = {
  counts: PreparedCounts;
  freePlaces: number | null;
  errors: { rowNumber: number; codes: ImportDraftRowError[] }[];
  columns: ImportFileColumn[];
};

export type PreparedImportSent = PreparedImportCheck & { id: string; expiresAt: string };

export type PreparedImportPage = {
  enabled: boolean;
  organization: { id: string; name: string; status: string };
  owner: { name: string | null; email: string | null; phone: string | null } | null;
  sites: { id: string; name: string }[];
  items: {
    id: string;
    siteName: string;
    preparedBy: string;
    totalRows: number;
    state: 'waiting' | 'confirmed' | 'refused' | 'expired' | 'withdrawn';
    createdAt: string;
    expiresAt: string;
    answeredAt: string | null;
    sourceDeletedAt: string | null;
    sourceDeletedBy: string | null;
  }[];
};

class CheckOnly extends Error {}

@Injectable()
export class PreparedImportsService {
  constructor(
    private readonly gate: CredentialGateService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly config: ConfigService,
  ) {}

  enabled(): boolean {
    return this.config.get<string>('GYMTRACK_PREPARED_IMPORTS_ENABLED') === 'true'
      && resolveGymtrackSupportWhatsapp(this.config.get<string>('GYMTRACK_WHATSAPP_PHONE')) !== null;
  }

  page(user: AuthenticatedUser, rawOrganizationId: unknown): Promise<PreparedImportPage> {
    return this.gate.withAllowedIdentityWrite(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      const organizationId = uuid(rawOrganizationId);
      const [row] = await tx.execute<{ page: Omit<PreparedImportPage, 'enabled'> | null }>(sql`
        SELECT private.prepared_member_import_page(${organizationId}::uuid) AS page
      `);
      if (!row?.page) throw new CustomerDomainError('NOT_FOUND');
      return { enabled: this.enabled(), ...row.page };
    });
  }

  async check(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawSiteId: unknown,
    rawSheet: unknown,
    request: Pick<Request, 'headers'> & AsyncIterable<unknown>,
  ): Promise<PreparedImportCheck> {
    const { organizationId, siteId, file } = await this.readFile(user, rawOrganizationId, rawSiteId, rawSheet, request);
    return this.gate.withAllowedIdentityWrite(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      const checked: PreparedImportCheck[] = [];
      try {
        await tx.transaction(async (attempt) => {
          const { counts, freePlaces, errors } = await this.prepare(attempt, user, organizationId, siteId, file.rows);
          checked.push({ counts, freePlaces, errors, columns: file.columns });
          throw new CheckOnly();
        });
      } catch (error) {
        if (!(error instanceof CheckOnly)) throw error;
      }
      const [result] = checked;
      if (!result) throw new CustomerDomainError('INTERNAL_ERROR');
      return result;
    });
  }

  async send(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawSiteId: unknown,
    rawSheet: unknown,
    request: Pick<Request, 'headers'> & AsyncIterable<unknown>,
  ): Promise<PreparedImportSent> {
    const { organizationId, siteId, file } = await this.readFile(user, rawOrganizationId, rawSiteId, rawSheet, request);
    return this.gate.withAllowedIdentityWrite(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      const { id, expiresAt, lastDay, counts, freePlaces, errors } =
        await this.prepare(tx, user, organizationId, siteId, file.rows);
      const lines = `${counts.total} ligne${counts.total > 1 ? 's' : ''}`;
      await addStaffNotification(tx, {
        organizationId,
        recipients: 'owners',
        eventKey: `member_import.prepared:${id}`,
        message: `Votre import est prêt : ${lines} à vérifier jusqu’au ${lastDay}.`,
        link: `/dashboard/members/import?organization=${organizationId}&draft=${id}`,
      });
      await recordAuditEvent(tx, {
        actorAuthUserId: user.id,
        eventType: 'member_import.prepared',
        organizationId,
        resourceType: 'member_import',
        resourceId: id,
        metadata: {
          totalRows: counts.total,
          readyRows: counts.ready,
          duplicateRows: counts.duplicate,
          errorRows: counts.error,
          skippedRows: 0,
          correctedRows: 0,
        },
        history: { category: 'member', siteId },
      });
      return { id, expiresAt, counts, freePlaces, errors, columns: file.columns };
    });
  }

  close(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawDraftId: unknown,
    action: 'withdraw' | 'source_deleted',
  ): Promise<{ id: string }> {
    return this.gate.withAllowedIdentityWrite(user, async (tx) => {
      await this.platformAdmins.require(tx, user.id);
      const organizationId = uuid(rawOrganizationId);
      const id = uuid(rawDraftId);
      const [row] = await tx.execute<{ state: 'changed' | 'unchanged' | 'conflict' | 'not_found' }>(sql`
        SELECT private.close_prepared_member_import(
          ${organizationId}::uuid, ${id}::uuid, ${action}, ${adminActorLabel(user)}
        ) AS state
      `);
      if (row?.state === 'not_found') throw new CustomerDomainError('NOT_FOUND');
      if (row?.state === 'conflict') throw new CustomerDomainError('BUSINESS_CONFLICT');
      if (row?.state === 'changed') {
        await recordAuditEvent(tx, {
          actorAuthUserId: user.id,
          eventType: action === 'withdraw' ? 'member_import.withdrawn' : 'member_import.source_deleted',
          organizationId,
          resourceType: 'member_import',
          resourceId: id,
        });
      }
      return { id };
    });
  }

  private async readFile(
    user: AuthenticatedUser,
    rawOrganizationId: unknown,
    rawSiteId: unknown,
    rawSheet: unknown,
    request: Pick<Request, 'headers'> & AsyncIterable<unknown>,
  ) {
    await this.gate.withAllowedIdentityRead(user, (tx) => this.platformAdmins.require(tx, user.id));
    const organizationId = uuid(rawOrganizationId);
    if (!this.enabled()) throw new CustomerDomainError('PREPARED_IMPORTS_DISABLED');
    const siteId = uuid(rawSiteId);
    const file = await readImportRows(request, parseOptionalSheet(rawSheet));
    return { organizationId, siteId, file };
  }

  private async prepare(
    tx: DatabaseTransaction,
    user: AuthenticatedUser,
    organizationId: string,
    siteId: string,
    rows: readonly ImportFileRow[],
  ): Promise<Extract<PreparedOutcome, { state: 'prepared' }>> {
    const [row] = await tx.execute<{ outcome: PreparedOutcome }>(sql`
      SELECT private.prepare_member_import(
        ${organizationId}::uuid, ${siteId}::uuid, ${JSON.stringify(rows)}::jsonb, ${adminActorLabel(user)}
      ) AS outcome
    `);
    if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
    const { outcome } = row;
    if (outcome.state === 'not_found') throw new CustomerDomainError('NOT_FOUND');
    if (outcome.state === 'inactive') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
    if (outcome.state === 'waiting') throw new CustomerDomainError('PREPARED_IMPORT_WAITING');
    return outcome;
  }
}
