import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { sql, type SQL } from 'drizzle-orm';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { isPasswordInput, verifyPassword } from '../auth/verify-password.js';
import { csvLine } from '../customer-domain/contracts/csv-cell.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { resolveScope, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction, IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { historyPageSql } from '../gym-history/gym-history.service.js';
import type { HistoryRow } from '../gym-history/gym-history.mapper.js';
import { bindStaffAdminScope } from '../staff/staff-scope.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import { exportFiles } from './export-files.js';
import { HISTORY_FILE, historyCells, historyColumns } from './history-file.js';
import { readMe } from './read-me.js';
import { ZipArchive } from './zip-archive.js';

const ROWS_PER_FETCH = 2_000;
const HISTORY_ROWS_PER_PAGE = 1_000;
const MAX_ZIP_BYTES = 50 * 1024 * 1024;
const BYTE_ORDER_MARK = '\uFEFF';

type RowPages = AsyncIterable<readonly string[][]>;

async function* csv(columns: readonly string[], pages: RowPages): AsyncGenerator<string> {
  yield BYTE_ORDER_MARK + csvLine(columns);
  for await (const page of pages) yield page.map(csvLine).join('');
}

function cellText(value: unknown): string {
  return typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';
}

@Injectable()
export class GymExportService {
  constructor(
    private readonly gate: CredentialGateService,
    private readonly config: ConfigService,
  ) {}

  async create(user: AuthenticatedUser | undefined, header: unknown, body: unknown, budget: IdentityReadBudget): Promise<Buffer[]> {
    if (!user) throw new CustomerDomainError('UNAUTHENTICATED');
    try {
      const { organizationId, password } = await this.gate.withAllowedIdentityRead(user, async (tx) => {
        const input = bodyRecord(body, ['password']);
        if (!isPasswordInput(input.password)) invalidRequest();
        const scope = await this.owner(tx, user, organizationHeader(header));
        return { organizationId: scope.organizationId, password: input.password };
      }, budget);
      await verifyPassword(this.config, user, password);
      const exported = await this.gate.withAllowedIdentityRead(
        user, (tx) => this.build(tx, user, organizationId, budget), budget, 'repeatable read', 'heavy',
      );
      await this.gate.withAllowedIdentityWrite(user, async (tx) => {
        await this.owner(tx, user, organizationId);
        const [outdated] = await tx.execute<{ outdated: boolean }>(sql`
          SELECT (
            SELECT COALESCE(sum(draft.undo_removed_count), 0)::int
            FROM app.member_import_drafts draft
            WHERE draft.organization_id = ${organizationId}::uuid
          ) > ${exported.undoneMembers}::int AS outdated
        `);
        if (outdated?.outdated) throw new CustomerDomainError('GYM_EXPORT_OUTDATED');
        await recordAuditEvent(tx, {
          actorAuthUserId: user.id,
          eventType: 'settings.data_exported',
          organizationId,
          resourceType: 'organization',
          resourceId: organizationId,
          history: { category: 'settings' },
        });
      });
      return exported.archive;
    } catch (error) {
      if (error instanceof CustomerDomainError || error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  private async owner(tx: DatabaseTransaction, user: AuthenticatedUser, organizationId: string): Promise<CustomerScope> {
    const scope = await resolveScope(tx, user.id, organizationId);
    if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
    return scope;
  }

  private async build(
    tx: DatabaseTransaction,
    user: AuthenticatedUser,
    organizationId: string,
    budget: IdentityReadBudget,
  ): Promise<{ archive: Buffer[]; undoneMembers: number }> {
    const scope = await this.owner(tx, user, organizationId);
    await bindStaffAdminScope(tx, scope);
    const [started] = await runObservedDatabaseTransaction('gym_export_lock', () => tx.execute<{
      acquired: boolean; gymName: string; createdAt: string; undoneMembers: number;
    }>(sql`
      SELECT pg_try_advisory_xact_lock(hashtextextended(gym.id::text, 230821)) AS acquired, gym.name AS "gymName",
        to_char(transaction_timestamp() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS "createdAt",
        (SELECT COALESCE(sum(draft.undo_removed_count), 0)::int
          FROM app.member_import_drafts draft
          WHERE draft.organization_id = gym.id) AS "undoneMembers",
        set_config('cursor_tuple_fraction', '1', true)
      FROM app.organizations AS gym WHERE gym.id = ${organizationId}::uuid`));
    if (!started) throw new CustomerDomainError('FORBIDDEN', 'organization_denied');
    if (!started.acquired) throw new CustomerDomainError('GYM_EXPORT_RUNNING');

    const createdAt = new Date(started.createdAt);
    const archive = new ZipArchive(createdAt, MAX_ZIP_BYTES);
    await archive.add('LISEZ-MOI.txt', [BYTE_ORDER_MARK + readMe(started.gymName, createdAt, scope.organizationStatus === 'suspended')]);
    for (const file of exportFiles) {
      await archive.add(file.name, csv(file.columns, this.rows(tx, file.rows(organizationId), budget)));
    }
    await archive.add(HISTORY_FILE, csv(historyColumns, this.history(tx, organizationId, budget)));
    return { archive: archive.finish(), undoneMembers: started.undoneMembers };
  }

  private async *rows(tx: DatabaseTransaction, query: SQL, budget: IdentityReadBudget): RowPages {
    await reserveReadStatement(tx, budget);
    await tx.execute(sql`DECLARE gym_export NO SCROLL CURSOR FOR ${query}`);
    let fetched: number;
    do {
      await reserveReadStatement(tx, budget);
      const page = await runObservedDatabaseTransaction('gym_export_rows', () =>
        tx.execute<{ cells: unknown[] }>(sql.raw(`FETCH FORWARD ${ROWS_PER_FETCH} FROM gym_export`)));
      fetched = page.length;
      if (fetched > 0) yield page.map(({ cells }) => cells.map(cellText));
    } while (fetched === ROWS_PER_FETCH);
    await tx.execute(sql`CLOSE gym_export`);
  }

  private async *history(tx: DatabaseTransaction, organizationId: string, budget: IdentityReadBudget): RowPages {
    await reserveReadStatement(tx, budget);
    const sites = await tx.execute<{ id: string; name: string }>(sql`
      SELECT site.id, site.name FROM app.sites AS site WHERE site.organization_id = ${organizationId}::uuid`);
    const siteNames = new Map(sites.map(({ id, name }) => [id, name]));
    let afterId: string | undefined;
    do {
      await reserveReadStatement(tx, budget);
      const query = historyPageSql(organizationId, { limit: HISTORY_ROWS_PER_PAGE, ...(afterId ? { afterId } : {}) });
      const page = await runObservedDatabaseTransaction('gym_history_page', () => tx.execute<HistoryRow>(query));
      const kept = page.slice(0, HISTORY_ROWS_PER_PAGE);
      yield kept.flatMap((row) => {
        const line = historyCells(row, siteNames);
        return line ? [line] : [];
      });
      afterId = page.length > HISTORY_ROWS_PER_PAGE ? kept.at(-1)?.id : undefined;
    } while (afterId);
  }
}
