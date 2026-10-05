import { and, eq } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import { sites } from '../database/schema/sites.schema.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';

export async function requireMemberSite(tx: DatabaseTransaction, organizationId: string, siteId: string): Promise<void> {
  const [site] = await tx.select({ id: sites.id }).from(sites).where(and(
    eq(sites.organizationId, organizationId), eq(sites.id, siteId),
  ));
  if (!site) throw new CustomerDomainError('FORBIDDEN');
}
