import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { resolveScope } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction, IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { calendarAnniversary } from '../payments/calendar.js';
import { REPORT_LIST_SIZE, reportListInput, type ReportListQuery } from './monthly-report-list.js';
import { monthlyReport, type MonthlyReportData } from './monthly-report.js';

type ReportAnswer = { state: 'denied' | 'invalid' } | ({ state: 'ready' } & MonthlyReportData);
type ReportLine = {
  sourceId: string;
  metric: string;
  siteId: string;
  occurredAt: string;
  itemId: string | null;
  label: string | null;
  amountMinor: string;
  member: { id: string; name: string; code: string } | null;
  person: string | null;
};
type ListAnswer = { state: 'denied' | 'invalid' } | {
  state: 'ready'; available: boolean; lines: number; count: number; amountMinor: string; items: ReportLine[];
};

export function reportMonth(raw: unknown): { month: string; from: string; until: string; previous: string } {
  if (typeof raw !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(raw)) invalidRequest();
  const from = `${raw}-01`;
  const year = Number(raw.slice(0, 4));
  const month = Number(raw.slice(5));
  const previous = month === 1 ? `${year - 1}-12-01` : `${year}-${String(month - 1).padStart(2, '0')}-01`;
  return { month: raw, from, until: calendarAnniversary(from, 1), previous };
}

@Injectable()
export class MonthlyReportService {
  constructor(private readonly gate: CredentialGateService) {}

  read(user: AuthenticatedUser, header: unknown, rawMonth: unknown, budget: IdentityReadBudget) {
    return this.ownerRead(user, header, budget, async (tx, organizationId) => {
      const { month, from, until, previous } = reportMonth(rawMonth);
      await reserveReadStatement(tx, budget);
      const [row] = await tx.execute<{
        comparedDays: number | null; hasInsurance: boolean; answer: ReportAnswer; previous: ReportAnswer;
      }>(sql`
        WITH clock AS MATERIALIZED (
          SELECT max((statement_timestamp() AT TIME ZONE site.timezone)::date) AS today
          FROM app.sites site WHERE site.organization_id = ${organizationId}::uuid
        ), compared AS MATERIALIZED (
          SELECT CASE WHEN today >= ${from}::date AND today < ${until}::date
            THEN LEAST(today - ${from}::date + 1, ${from}::date - ${previous}::date) END AS days
          FROM clock
        )
        SELECT compared.days AS "comparedDays",
          EXISTS (SELECT 1 FROM app.organization_insurance_settings insurance
            WHERE insurance.organization_id = ${organizationId}::uuid AND insurance.enabled) AS "hasInsurance",
          private.monthly_report(${organizationId}::uuid, ${from}::date, ${until}::date) AS answer,
          private.monthly_report(${organizationId}::uuid, ${previous}::date,
            COALESCE(${previous}::date + compared.days, ${from}::date)) AS previous
        FROM compared
      `);
      if (row?.answer.state !== 'ready' || row.previous.state !== 'ready') throw new CustomerDomainError('FORBIDDEN');
      if (!row.answer.sites.some((site) => site.started)) invalidRequest();
      const { finished: _finished, ...before } = monthlyReport(row.previous);
      return {
        month, ...monthlyReport(row.answer), hasInsurance: row.hasInsurance,
        previous: { month: previous.slice(0, 7), days: row.comparedDays, ...before },
      };
    });
  }

  list(user: AuthenticatedUser, header: unknown, query: ReportListQuery & { month?: unknown }, budget: IdentityReadBudget) {
    return this.ownerRead(user, header, budget, async (tx, organizationId) => {
      const { month, from, until } = reportMonth(query.month);
      const input = reportListInput(query);
      await reserveReadStatement(tx, budget);
      const [row] = await tx.execute<{ answer: ListAnswer }>(sql`
        SELECT private.monthly_report_list(${organizationId}::uuid, ${from}::date, ${until}::date,
          ${textArray(input.metrics)}, ${input.siteId}::uuid, ${input.item}::text, ${textArray(input.sources)},
          ${input.offset}::integer, ${REPORT_LIST_SIZE}::integer) AS answer
      `);
      if (row?.answer.state !== 'ready') throw new CustomerDomainError('FORBIDDEN');
      const { available, lines, count, amountMinor, items } = row.answer;
      return { month, available, lines, count, amountMinor, offset: input.offset, limit: REPORT_LIST_SIZE, items };
    });
  }

  private async ownerRead<T>(
    user: AuthenticatedUser,
    header: unknown,
    budget: IdentityReadBudget,
    work: (tx: DatabaseTransaction, organizationId: string) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.gate.withAllowedIdentityRead(user, async (tx) => {
        const scope = await resolveScope(tx, user.id, organizationHeader(header));
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN');
        return work(tx, scope.organizationId);
      }, budget, undefined, 'heavy');
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}

function textArray(values: readonly string[]) {
  return values.length ? sql`ARRAY[${sql.join(values.map((value) => sql`${value}`), sql`, `)}]::text[]` : sql`ARRAY[]::text[]`;
}
