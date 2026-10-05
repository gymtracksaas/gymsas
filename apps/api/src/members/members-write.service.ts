import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { DatabaseService } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import { memberInsert, memberUpdate, toMember } from '../customer-domain/index.js';
import type { CreateMember, PatchMember } from '../customer-domain/index.js';
import type { Member } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { customerPredicate, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { requireMemberSite } from './member-site-access.js';

@Injectable()
export class MembersWriteService {
  constructor(private readonly database: DatabaseService) {}

  async create(user: AuthenticatedUser, organizationId: string, input: CreateMember): Promise<Member> {
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader: organizationId, resource: 'members', siteId: input.siteId,
      }, async (tx, scope) => {
        await requireMemberSite(tx, scope.organizationId, input.siteId);
        const values = memberInsert(scope.organizationId, input);
        // Keep the SQL insert list aligned exactly with the runtime column grant.
        // PostgreSQL supplies id and both timestamps using their defaults.
        const [inserted] = await tx.execute(sql`
          INSERT INTO app.customers (
            organization_id, site_id, first_name, last_name, phone, email, status
          ) VALUES (
            ${values.organizationId}, ${values.siteId}, ${values.firstName},
            ${values.lastName}, ${values.phone}, ${values.email}, ${values.status}
          )
          RETURNING id
        `);
        const memberId = inserted?.['id'];
        if (typeof memberId !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');

        const [row] = await tx.select().from(customers).where(and(
          customerPredicate(scope, customers), eq(customers.id, memberId),
        ));
        if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
        return toMember(row);
      });
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async patch(user: AuthenticatedUser, organizationId: string, memberId: string, patch: PatchMember): Promise<Member> {
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader: organizationId, resource: 'members',
      }, async (tx, scope) => {
        const [row] = await tx.update(customers).set(memberUpdate(patch, new Date()))
          .where(and(eq(customers.id, memberId), customerPredicate(scope, customers)))
          .returning();
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        return toMember(row);
      });
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
