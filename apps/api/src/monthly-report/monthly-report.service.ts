import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { resolveScope } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import type { IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { calendarAnniversary } from '../payments/calendar.js';
import { monthlyReport, type MonthlyReportData } from './monthly-report.js';

type ReportAnswer = { state: 'denied' | 'invalid' } | ({ state: 'ready' } & MonthlyReportData);

export function reportMonth(raw: unknown): { month: string; from: string; until: string } {
  if (typeof raw !== 'string' || !/^20\d{2}-(0[1-9]|1[0-2])$/.test(raw)) invalidRequest();
  const from = `${raw}-01`;
  return { month: raw, from, until: calendarAnniversary(from, 1) };
}

@Injectable()
export class MonthlyReportService {
  constructor(private readonly gate: CredentialGateService) {}

  async read(user: AuthenticatedUser, header: unknown, rawMonth: unknown, budget: IdentityReadBudget) {
    try {
      return await this.gate.withAllowedIdentityRead(user, async (tx) => {
        const scope = await resolveScope(tx, user.id, organizationHeader(header));
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN');
        const { month, from, until } = reportMonth(rawMonth);
        await reserveReadStatement(tx, budget);
        const [row] = await tx.execute<{ answer: ReportAnswer }>(sql`
          SELECT private.monthly_report(${scope.organizationId}::uuid, ${from}::date, ${until}::date) AS answer
        `);
        if (row?.answer.state !== 'ready') throw new CustomerDomainError('FORBIDDEN');
        if (!row.answer.sites.some((site) => site.started)) invalidRequest();
        return { month, ...monthlyReport(row.answer) };
      }, budget, undefined, 'heavy');
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}
