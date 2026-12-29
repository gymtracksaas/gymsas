import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { accountPhotos } from '../database/schema/account-photos.schema.js';
import { customers } from '../database/schema/customers.schema.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { staffMemberships } from '../database/schema/staff-memberships.schema.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertCustomerPermission, customerPredicate, deferredInput, resolveScope, withCustomerRead, withCustomerWrite, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader as parseOrganizationHeader, uuid } from '../customer-domain/validation/scalars.js';
import { bindStaffAdminScope } from '../staff/staff-scope.js';
import { ProfilePhotoStorageService } from './profile-photo-storage.service.js';
import { readProfilePhoto } from './photo-file.js';
import { encodeProfilePhoto } from './photo-processing.js';

type StoredPhoto = { prefix: string; version: string | null };
type VersionChange = { version: string | null; expected?: string };
type PhotoSubject = {
  read: () => Promise<StoredPhoto>;
  change: (change?: VersionChange) => Promise<StoredPhoto>;
};
export type ProfilePhotoRead = { version: string; bytes: Buffer | null };

function matchesEtag(header: unknown, version: string): boolean {
  return typeof header === 'string' && header.split(',').some((tag) => tag.trim().replace(/^W\//, '') === `"${version}"`);
}

@Injectable()
export class ProfilePhotosService {
  private readonly logger = new Logger(ProfilePhotosService.name);

  constructor(
    private readonly database: DatabaseService,
    private readonly storage: ProfilePhotoStorageService,
    private readonly rollout: RbacRolloutState,
  ) {}

  private member(user: AuthenticatedUser, organizationHeader: unknown, rawMemberId: unknown): PhotoSubject {
    const memberId = deferredInput(() => uuid(rawMemberId));
    const operation = { organizationHeader, resource: 'members' as const, rbacRollout: this.rollout };
    const visible = (scope: CustomerScope) => and(eq(customers.id, memberId.value()), customerPredicate(scope, customers));
    const stored = (scope: CustomerScope, member: { id: string; version: string | null }): StoredPhoto =>
      ({ prefix: `members/${scope.organizationId}/${member.id}`, version: member.version });
    const columns = { id: customers.id, siteId: customers.siteId, version: customers.photoVersion };
    return {
      read: () => withCustomerRead(this.database, user, { ...operation, permission: 'members.read' }, async (tx, scope) => {
        const [member] = await tx.select(columns).from(customers).where(visible(scope));
        if (!member) throw new CustomerDomainError('NOT_FOUND');
        return stored(scope, member);
      }, memberId.validate),
      change: (change) => withCustomerWrite(this.database, user, {
        ...operation, permission: 'members.update', alsoRequire: 'members.read',
      }, async (tx, scope) => {
        const [member] = await tx.select(columns).from(customers).where(visible(scope));
        if (!member) throw new CustomerDomainError('NOT_FOUND');
        assertCustomerPermission(scope, { resource: 'members', permission: 'members.update', siteId: member.siteId }, true, this.rollout);
        assertCustomerPermission(scope, { resource: 'members', permission: 'members.read', siteId: member.siteId }, false, this.rollout);
        if (change && (change.expected === undefined || change.expected === member.version)) {
          const updated = await tx.update(customers).set({ photoVersion: change.version }).where(visible(scope)).returning({ id: customers.id });
          if (updated.length !== 1) throw new CustomerDomainError('NOT_FOUND');
        }
        return stored(scope, member);
      }, memberId.validate),
    };
  }

  private own(user: AuthenticatedUser): PhotoSubject {
    const gate = new CredentialGateService(this.database);
    const authUserId = uuid(user.id);
    const prefix = `users/${authUserId}`;
    const owned = eq(accountPhotos.authUserId, authUserId);
    const select = (tx: DatabaseTransaction) => tx.select({ version: accountPhotos.photoVersion }).from(accountPhotos).where(owned);
    return {
      read: () => gate.withAllowedIdentityRead(user, async (tx) => ({ prefix, version: (await select(tx))[0]?.version ?? null })),
      change: (change) => gate.withAllowedIdentityWrite(user, async (tx) => {
        if (!change) return { prefix, version: (await select(tx))[0]?.version ?? null };
        await tx.insert(accountPhotos).values({ authUserId }).onConflictDoNothing();
        const [current] = await select(tx).for('update');
        if (!current) throw new CustomerDomainError('SERVICE_UNAVAILABLE');
        if (change.expected === undefined || change.expected === current.version) {
          await tx.update(accountPhotos).set({ photoVersion: change.version }).where(owned);
        }
        return { prefix, version: current.version };
      }),
    };
  }


  private organization(user: AuthenticatedUser, organizationHeader: unknown): PhotoSubject {
    const gate = new CredentialGateService(this.database);
    return {
      read: () => gate.withAllowedIdentityRead(user, async (tx) => {
        const organizationId = parseOrganizationHeader(organizationHeader);
        const scope = await resolveScope(tx, user.id, organizationId);
        const [org] = await tx
          .select({ version: organizations.logoVersion })
          .from(organizations)
          .where(eq(organizations.id, scope.organizationId));
        if (!org) throw new CustomerDomainError('NOT_FOUND');
        return { prefix: `organizations/${scope.organizationId}`, version: org.version };
      }),
      change: (change) => withCustomerWrite(this.database, user, {
        organizationHeader,
        resource: 'sites',
        rbacRollout: this.rollout,
      }, async (tx, scope) => {
        if (scope.role !== 'owner') {
          throw new CustomerDomainError('FORBIDDEN');
        }
        const [org] = await tx
          .select({ version: organizations.logoVersion })
          .from(organizations)
          .where(eq(organizations.id, scope.organizationId))
          .for('update');
        if (!org) throw new CustomerDomainError('NOT_FOUND');
        if (change && (change.expected === undefined || change.expected === org.version)) {
          await tx
            .update(organizations)
            .set({ logoVersion: change.version, updatedAt: new Date() })
            .where(eq(organizations.id, scope.organizationId));
        }
        return { prefix: `organizations/${scope.organizationId}`, version: org.version };
      }),
    };
  }

  private staff(user: AuthenticatedUser, organizationHeader: unknown, rawStaffId: unknown): PhotoSubject['read'] {
    const staffId = deferredInput(() => uuid(rawStaffId));
    return () => withCustomerRead(this.database, user, { organizationHeader, resource: 'staff' }, async (tx, scope) => {
      await bindStaffAdminScope(tx, scope);
      const [staff] = await tx.select({ authUserId: staffMemberships.authUserId, version: accountPhotos.photoVersion })
        .from(staffMemberships)
        .leftJoin(accountPhotos, eq(accountPhotos.authUserId, staffMemberships.authUserId))
        .where(and(eq(staffMemberships.organizationId, scope.organizationId), eq(staffMemberships.id, staffId.value())));
      if (!staff) throw new CustomerDomainError('NOT_FOUND');
      return { prefix: `users/${staff.authUserId}`, version: staff.version };
    }, staffId.validate);
  }

  private async load(authorize: PhotoSubject['read'], cached: unknown): Promise<ProfilePhotoRead> {
    let missing: string | undefined;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { prefix, version } = await this.translated(authorize);
      if (!version || version === missing) break;
      if (matchesEtag(cached, version)) return { version, bytes: null };
      const bytes = await this.storage.read({ prefix, version });
      if (bytes) return { version, bytes };
      missing = version;
    }
    throw new CustomerDomainError('NOT_FOUND');
  }

  private async replace(subject: PhotoSubject, request: Request): Promise<{ photoVersion: string }> {
    const { prefix } = await this.translated(() => subject.change());
    const bytes = await encodeProfilePhoto(await readProfilePhoto(request));
    const version = randomUUID();
    await this.storage.write({ prefix, version }, bytes);
    let previous: StoredPhoto;
    try {
      previous = await this.translated(() => subject.change({ version }));
    } catch (error) {
      if (error instanceof CustomerDomainError && error.getStatus() < 500) {
        await this.cleanup(() => this.storage.remove({ prefix, version }));
      }
      throw error;
    }
    const replaced = previous.version;
    if (replaced) await this.cleanup(() => this.storage.remove({ prefix, version: replaced }));
    return { photoVersion: version };
  }

  private async clear(subject: PhotoSubject): Promise<void> {
    const { prefix, version } = await this.translated(() => subject.change());
    if (!version) return;
    await this.storage.remove({ prefix, version });
    await this.translated(() => subject.change({ version: null, expected: version }));
  }

  private async translated<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  private async cleanup(work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch {
      this.logger.warn('Profile photo cleanup failed; unreferenced private objects remain');
    }
  }

  readMember(user: AuthenticatedUser, organizationId: unknown, memberId: unknown, cached: unknown) {
    return this.load(this.member(user, organizationId, memberId).read, cached);
  }

  writeMember(user: AuthenticatedUser, organizationId: unknown, memberId: unknown, request: Request) {
    return this.replace(this.member(user, organizationId, memberId), request);
  }

  removeMember(user: AuthenticatedUser, organizationId: unknown, memberId: unknown) {
    return this.clear(this.member(user, organizationId, memberId));
  }

  readStaff(user: AuthenticatedUser, organizationId: unknown, staffId: unknown, cached: unknown) {
    return this.load(this.staff(user, organizationId, staffId), cached);
  }

  readOwn(user: AuthenticatedUser, cached: unknown) {
    return this.load(this.own(user).read, cached);
  }

  writeOwn(user: AuthenticatedUser, request: Request) {
    return this.replace(this.own(user), request);
  }

  removeOwn(user: AuthenticatedUser) {
    return this.clear(this.own(user));
  }

  readOrganization(user: AuthenticatedUser, organizationId: unknown, cached: unknown) {
    return this.load(this.organization(user, organizationId).read, cached);
  }

  writeOrganization(user: AuthenticatedUser, organizationId: unknown, request: Request) {
    return this.replace(this.organization(user, organizationId), request);
  }

  removeOrganization(user: AuthenticatedUser, organizationId: unknown) {
    return this.clear(this.organization(user, organizationId));
  }
}
