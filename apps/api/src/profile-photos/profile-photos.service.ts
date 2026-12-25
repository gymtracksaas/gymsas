import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertCustomerPermission, customerPredicate, deferredInput, withCustomerRead, withCustomerWrite, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { ProfilePhotoStorageService } from './profile-photo-storage.service.js';
import { readProfilePhoto } from './photo-file.js';

@Injectable()
export class ProfilePhotosService {
  constructor(
    private readonly database: DatabaseService,
    private readonly storage: ProfilePhotoStorageService,
    private readonly rollout: RbacRolloutState,
  ) {}

  private async memberPath(user: AuthenticatedUser, organizationHeader: unknown, rawMemberId: unknown, write: boolean): Promise<string> {
    const memberId = deferredInput(() => uuid(rawMemberId));
    const operation = {
      organizationHeader,
      resource: 'members' as const,
      permission: write ? 'members.update' as const : 'members.read' as const,
      ...(write ? { alsoRequire: 'members.read' as const } : {}),
      rbacRollout: this.rollout,
    };
    const select = async (tx: DatabaseTransaction, scope: CustomerScope) => {
      const [member] = await tx.select({ id: customers.id, siteId: customers.siteId })
        .from(customers)
        .where(and(eq(customers.id, memberId.value()), customerPredicate(scope, customers)));
      if (!member) throw new CustomerDomainError('NOT_FOUND');
      if (write) {
        assertCustomerPermission(scope, { resource: 'members', permission: 'members.update', siteId: member.siteId }, true, this.rollout);
        assertCustomerPermission(scope, { resource: 'members', permission: 'members.read', siteId: member.siteId }, false, this.rollout);
      }
      return `members/${scope.organizationId}/${member.id}/avatar`;
    };
    try {
      return write
        ? await withCustomerWrite(this.database, user, operation, select, memberId.validate)
        : await withCustomerRead(this.database, user, operation, select, memberId.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  private async staffPath(user: AuthenticatedUser, organizationHeader: unknown, rawStaffId: unknown): Promise<string> {
    const staffId = deferredInput(() => uuid(rawStaffId));
    try {
      return await withCustomerRead(this.database, user, {
        organizationHeader, resource: 'staff',
      }, async (tx, scope) => {
        const [staff] = await tx.select({ authUserId: staffMemberships.authUserId })
          .from(staffMemberships)
          .where(and(eq(staffMemberships.organizationId, scope.organizationId), eq(staffMemberships.id, staffId.value())));
        if (!staff) throw new CustomerDomainError('NOT_FOUND');
        return `users/${staff.authUserId}/avatar`;
      }, staffId.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  private async ownPath(user: AuthenticatedUser): Promise<string> {
    await new CredentialGateService(this.database).withAllowedIdentityRead(user, async () => undefined);
    return `users/${uuid(user.id)}/avatar`;
  }

  async readMember(user: AuthenticatedUser, organizationId: unknown, memberId: unknown) {
    return this.storage.read(await this.memberPath(user, organizationId, memberId, false));
  }

  async writeMember(user: AuthenticatedUser, organizationId: unknown, memberId: unknown, request: Request) {
    const path = await this.memberPath(user, organizationId, memberId, true);
    await this.storage.write(path, await readProfilePhoto(request));
  }

  async removeMember(user: AuthenticatedUser, organizationId: unknown, memberId: unknown) {
    await this.storage.remove(await this.memberPath(user, organizationId, memberId, true));
  }

  async readStaff(user: AuthenticatedUser, organizationId: unknown, staffId: unknown) {
    return this.storage.read(await this.staffPath(user, organizationId, staffId));
  }

  async readOwn(user: AuthenticatedUser) {
    return this.storage.read(await this.ownPath(user));
  }

  async writeOwn(user: AuthenticatedUser, request: Request) {
    const path = await this.ownPath(user);
    await this.storage.write(path, await readProfilePhoto(request));
  }

  async removeOwn(user: AuthenticatedUser) {
    await this.storage.remove(await this.ownPath(user));
  }
}
