import { CredentialGateService } from '../auth/credential-gate.service.js';
import { Injectable } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainError, type CustomerErrorCode } from '../customer-domain/errors/customer-domain.error.js';
import { deferredInput, readCustomerScope, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type IdentityReadBudget } from '../database/database.service.js';
import { sites } from '../database/schema/sites.schema.js';

const siteFields = {
  id: sites.id,
  organizationId: sites.organizationId,
  name: sites.name,
  timezone: sites.timezone,
  cashClosingTime: sql<string>`left(${sites.cashClosingTime}::text,5)`,
};

type Site = Pick<typeof sites.$inferSelect, keyof typeof siteFields>;

const saveErrors = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  limit: 'SITE_LIMIT_REACHED',
  not_found: 'NOT_FOUND',
  invalid: 'VALIDATION_ERROR',
} as const satisfies Record<string, CustomerErrorCode>;

type SaveResult = { state: 'saved'; site: Site } | { state: keyof typeof saveErrors };

@Injectable()
export class SitesService {
  constructor(private readonly database: DatabaseService,
    private readonly gate: CredentialGateService = new CredentialGateService(database)) {}

  list(user: AuthenticatedUser, organizationHeader: unknown, validate?: () => void, budget?: IdentityReadBudget) {
    return this.gate.withAllowedIdentityRead(user, (tx) => {
      validate?.();
      return readCustomerScope(tx, user, { organizationHeader, resource: 'sites' },
        async (tx, scope) => {
          const items = await tx.select(siteFields).from(sites)
            .where(eq(sites.organizationId, scope.organizationId))
            .orderBy(asc(sites.name), asc(sites.id));
          return { items, siteLimit: 2 };
        });
    }, budget);
  }

  save(user: AuthenticatedUser, organizationHeader: unknown, rawSiteId: unknown, input: () => { name: string; timezone?: string }) {
    const deferred = deferredInput(() => ({
      siteId: rawSiteId === undefined || rawSiteId === null ? null : uuid(rawSiteId),
      input: input(),
    }));
    return withCustomerWrite(this.database, user, { organizationHeader, resource: 'sites' },
      async (tx, scope) => {
        const { siteId, input: parsed } = deferred.value();
        const [row] = await tx.execute<{ result: SaveResult }>(sql`
          SELECT private.owner_save_site(${scope.organizationId}::uuid, ${siteId}::uuid,
            ${parsed.name}::text, ${parsed.timezone ?? null}::text) AS result
        `);
        if (!row?.result) throw new CustomerDomainError('INTERNAL_ERROR');
        if (row.result.state === 'saved') return row.result.site;
        throw new CustomerDomainError(saveErrors[row.result.state]);
      }, deferred.validate);
  }
}
