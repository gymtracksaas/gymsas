import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, desc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import { DatabaseService } from '../database/database.service.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { sites } from '../database/schema/sites.schema.js';
import { staffInvitations } from '../owner-invitations/owner-invitations.schema.js';
import { PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { AdminAuditService } from './admin-audit.service.js';
import { lockOrganizationForAdminWrite } from './organization-write-lock.js';

const orgPatchFields = [
  'name',
  'phone',
  'email',
  'currency',
  'timezone',
] as const;
const sitePatchFields = ['name', 'timezone'] as const;
const MAX_ORGANIZATION_PAGE = 5001;
type OrgPatch = Partial<
  Pick<typeof organizations.$inferInsert, (typeof orgPatchFields)[number]>
>;
type SitePatch = Partial<
  Pick<typeof sites.$inferInsert, (typeof sitePatchFields)[number]>
>;

function validateObject(
  value: unknown,
  allowed: readonly string[],
  required: readonly string[] = [],
): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException('Invalid request body');
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some((key) => !allowed.includes(key)))
    throw new BadRequestException('Unsupported field');
  for (const key of required)
    if (!(key in input)) throw new BadRequestException(`${key} is required`);
  if (Object.keys(input).length === 0)
    throw new BadRequestException('At least one field is required');
  for (const key of Object.keys(input)) {
    const item = input[key];
    if (key === 'phone' || key === 'email') {
      if (item !== null && typeof item !== 'string')
        throw new BadRequestException(`Invalid ${key}`);
    } else if (typeof item !== 'string' || item.trim().length === 0) {
      throw new BadRequestException(`Invalid ${key}`);
    }
  }
  return input;
}

function validateTextLimits(
  input: Record<string, unknown>,
  limits: Record<string, number>,
) {
  for (const [key, limit] of Object.entries(limits)) {
    const value = input[key];
    if (typeof value === 'string' && value.length > limit)
      throw new BadRequestException(`Invalid ${key}`);
  }
}

function validateTimezone(value: unknown) {
  if (value === undefined) return;
  if (typeof value !== 'string' || value.length > 50)
    throw new BadRequestException('Invalid timezone');
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
  } catch {
    throw new BadRequestException('Invalid timezone');
  }
}

export function validateSiteCreate(body: unknown): {
  name: string;
  timezone?: string;
} {
  const input = validateObject(body, ['name', 'timezone'], ['name']);
  validateTextLimits(input, { name: 150 });
  validateTimezone(input.timezone);
  return {
    name: input.name as string,
    timezone: input.timezone as string | undefined,
  };
}

function validateCurrency(value: unknown) {
  if (
    value !== undefined &&
    (typeof value !== 'string' || !/^[A-Z]{3}$/.test(value))
  )
    throw new BadRequestException('Invalid currency');
}

function validateUuid(value: string) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    )
  )
    throw new BadRequestException('Invalid identifier');
}

function isValidEmail(value: string) {
  const atIndex = value.indexOf('@');
  const domainDotIndex = value.indexOf('.', atIndex + 1);
  return (
    atIndex > 0 &&
    atIndex === value.lastIndexOf('@') &&
    domainDotIndex > atIndex + 1 &&
    domainDotIndex < value.length - 1 &&
    !/\s/.test(value)
  );
}

function pgCode(error: unknown): string | undefined {
  if (error && typeof error === 'object' && 'code' in error)
    return String(error.code);
  if (error && typeof error === 'object' && 'cause' in error)
    return pgCode(error.cause);
  return undefined;
}

@Injectable()
export class AdminProvisioningService {
  constructor(
    private readonly database: DatabaseService,
    private readonly audit: AdminAuditService,
    private readonly platformAdmins: PlatformAdminService,
  ) {}

  listOrganizations(authUserId: string) {
    return this.database.withIdentity(authUserId, (tx) =>
      tx.select().from(organizations).orderBy(organizations.name),
    );
  }

  async listOrganizationSummaries(
    authUserId: string,
    {
      page: pageInput,
      query,
      status,
    }: { page?: unknown; query?: unknown; status?: unknown },
  ) {
    const page =
      pageInput === undefined
        ? 1
        : typeof pageInput === 'string' && /^[1-9][0-9]*$/.test(pageInput)
          ? Number(pageInput)
          : NaN;
    if (!Number.isSafeInteger(page) || page < 1 || page > MAX_ORGANIZATION_PAGE)
      throw new BadRequestException('Invalid page');
    if (
      query !== undefined &&
      (typeof query !== 'string' || query.length > 150 || query.includes('\0'))
    )
      throw new BadRequestException('Invalid organization search');
    if (
      status !== undefined &&
      status !== 'provisioning' &&
      status !== 'active' &&
      status !== 'suspended'
    )
      throw new BadRequestException('Invalid lifecycle status');

    const search = query?.trim();
    const limit = 20;
    return this.database.withIdentity(
      authUserId,
      async (tx) => {
        if (!(await this.platformAdmins.isEligible(tx, authUserId))) {
          throw new ForbiddenException('Platform Admin access required');
        }
        const organizationsPage = await tx
          .select()
          .from(organizations)
          .where(
            and(
              status === undefined
                ? undefined
                : eq(organizations.status, status),
              search
                ? sql`(
            strpos(lower(${organizations.name}), lower(${search})) > 0
            OR strpos(lower(${organizations.slug}), lower(${search})) > 0
          )`
                : undefined,
            ),
          )
          .orderBy(organizations.name, organizations.id)
          .limit(limit + 1)
          .offset((page - 1) * limit);
        const hasMore =
          page < MAX_ORGANIZATION_PAGE && organizationsPage.length > limit;
        const rows = organizationsPage.slice(0, limit);
        const policy = await tx.execute(sql`
        SELECT 1 FROM pg_catalog.pg_policies
        WHERE schemaname = 'app' AND tablename = 'staff_memberships'
          AND policyname = 'admin_directory_owner_readiness_select'
      `);
        if (policy.length !== 1)
          throw new ServiceUnavailableException(
            'Organization summary unavailable',
          );
        if (rows.length === 0) return { page, hasMore, items: [] };
        const ids = rows.map((row) => row.id);
        await tx.execute(
          sql`SELECT set_config('gymtrack.admin_directory_organization_ids', ${JSON.stringify(ids)}, true)`,
        );
        const idList = sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        );
        const siteCounts = await tx.execute(sql`
        SELECT organization_id, count(*)::int AS count FROM app.sites
        WHERE organization_id IN (${idList}) GROUP BY organization_id
      `);
        const ownerCounts = await tx.execute(sql`
        SELECT organization_id, count(*)::int AS count FROM app.staff_memberships
        WHERE organization_id IN (${idList}) AND role = 'owner' AND revoked_at IS NULL
        GROUP BY organization_id
      `);
        const invitations = await tx
          .selectDistinctOn([staffInvitations.organizationId], {
            organizationId: staffInvitations.organizationId,
            id: staffInvitations.id,
            targetEmail: staffInvitations.targetEmail,
            targetRole: staffInvitations.targetRole,
            expiresAt: staffInvitations.expiresAt,
            createdAt: staffInvitations.createdAt,
          })
          .from(staffInvitations)
          .where(
            and(
              inArray(staffInvitations.organizationId, ids),
              eq(staffInvitations.targetRole, 'owner'),
              isNull(staffInvitations.consumedAt),
              isNull(staffInvitations.revokedAt),
              gt(staffInvitations.expiresAt, sql`now()`),
            ),
          )
          .orderBy(
            staffInvitations.organizationId,
            desc(staffInvitations.createdAt),
            desc(staffInvitations.id),
          );
        return {
          page,
          hasMore,
          items: rows.map((organization) => {
            const siteCount = Number(
              siteCounts.find(
                (item) => item['organization_id'] === organization.id,
              )?.['count'] ?? 0,
            );
            const activeOwnerCount = Number(
              ownerCounts.find(
                (item) => item['organization_id'] === organization.id,
              )?.['count'] ?? 0,
            );
            const missing: string[] = [];
            if (siteCount < 1) missing.push('site_required');
            if (activeOwnerCount !== 1) missing.push('active_owner_required');
            const invitation = invitations.find(
              (item) => item.organizationId === organization.id,
            );
            return {
              organization,
              readiness: {
                siteCount,
                activeOwnerCount,
                ready: missing.length === 0,
                missing,
              },
              invitations: invitation
                ? [
                    {
                      id: invitation.id,
                      targetEmail: invitation.targetEmail,
                      targetRole: invitation.targetRole,
                      expiresAt: invitation.expiresAt,
                      createdAt: invitation.createdAt,
                    },
                  ]
                : [],
            };
          }),
        };
      },
      'repeatable read',
    );
  }

  async getOrganization(authUserId: string, organizationId: string) {
    validateUuid(organizationId);
    return this.database.withIdentity(authUserId, async (tx) => {
      const [row] = await tx
        .select()
        .from(organizations)
        .where(eq(organizations.id, organizationId));
      if (!row) throw new NotFoundException('Organization not found');
      return row;
    });
  }

  async createOrganization(authUserId: string, body: unknown) {
    const input = validateObject(
      body,
      ['name', 'slug', 'phone', 'email', 'currency', 'timezone'],
      ['name', 'slug'],
    );
    if (
      typeof input.slug !== 'string' ||
      input.slug.length > 100 ||
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(input.slug)
    )
      throw new BadRequestException('Invalid slug');
    validateTextLimits(input, { name: 150, phone: 30, email: 255 });
    validateCurrency(input.currency);
    validateTimezone(input.timezone);
    if (typeof input.email === 'string' && !isValidEmail(input.email))
      throw new BadRequestException('Invalid email');
    try {
      return await this.database.withIdentityWrite(authUserId, async (tx) => {
        const [row] = await tx
          .insert(organizations)
          .values({
            name: input.name as string,
            slug: input.slug as string,
            phone: input.phone as string | null | undefined,
            email: input.email as string | null | undefined,
            currency: input.currency as string | undefined,
            timezone: input.timezone as string | undefined,
          })
          .returning();
        await this.audit.record(tx, {
          actorAuthUserId: authUserId,
          eventType: 'organization.created',
          organizationId: row.id,
          resourceType: 'organization',
          resourceId: row.id,
        });
        return row;
      });
    } catch (error) {
      if (pgCode(error) === '23505')
        throw new ConflictException('Organization slug already exists');
      throw error;
    }
  }

  async updateOrganization(
    authUserId: string,
    organizationId: string,
    body: unknown,
  ) {
    const input = validateObject(body, orgPatchFields) as OrgPatch;
    validateUuid(organizationId);
    validateTextLimits(input, { name: 150, phone: 30, email: 255 });
    validateCurrency(input.currency);
    validateTimezone(input.timezone);
    if (typeof input.email === 'string' && !isValidEmail(input.email))
      throw new BadRequestException('Invalid email');
    return this.database.withIdentityWrite(authUserId, async (tx) => {
      const current = await lockOrganizationForAdminWrite(tx, organizationId);
      if (!current) throw new NotFoundException('Organization not found');
      const [row] = await tx
        .update(organizations)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(organizations.id, organizationId))
        .returning();
      await this.audit.record(tx, {
        actorAuthUserId: authUserId,
        eventType: 'organization.updated',
        organizationId,
        resourceType: 'organization',
        resourceId: organizationId,
        metadata: { changedFields: Object.keys(input).sort((a, b) => a.localeCompare(b)) },
      });
      return row;
    });
  }

  async listSites(authUserId: string, organizationId: string) {
    validateUuid(organizationId);
    return this.database.withIdentity(authUserId, async (tx) => {
      const [org] = await tx
        .select({ id: organizations.id })
        .from(organizations)
        .where(eq(organizations.id, organizationId));
      if (!org) throw new NotFoundException('Organization not found');
      return tx
        .select()
        .from(sites)
        .where(eq(sites.organizationId, organizationId))
        .orderBy(sites.name);
    });
  }

  async getSite(authUserId: string, organizationId: string, siteId: string) {
    validateUuid(organizationId);
    validateUuid(siteId);
    return this.database.withIdentity(authUserId, async (tx) => {
      const [row] = await tx
        .select()
        .from(sites)
        .where(
          and(eq(sites.organizationId, organizationId), eq(sites.id, siteId)),
        );
      if (!row) throw new NotFoundException('Site not found');
      return row;
    });
  }

  async createSite(authUserId: string, organizationId: string, body: unknown) {
    const input = validateSiteCreate(body);
    validateUuid(organizationId);
    return this.database.withIdentityWrite(authUserId, async (tx) => {
      const org = await lockOrganizationForAdminWrite(tx, organizationId);
      if (!org) throw new NotFoundException('Organization not found');
      if (org.status === 'provisioning')
        throw new ConflictException('The Owner must complete first-site onboarding');
      const [row] = await tx
        .insert(sites)
        .values({
          organizationId,
          name: input.name as string,
          timezone: (input.timezone as string | undefined) ?? org.timezone,
        })
        .returning();
      await this.audit.record(tx, {
        actorAuthUserId: authUserId,
        eventType: 'site.created',
        organizationId,
        resourceType: 'site',
        resourceId: row.id,
      });
      return row;
    });
  }

  async updateSite(
    authUserId: string,
    organizationId: string,
    siteId: string,
    body: unknown,
  ) {
    const input = validateObject(body, sitePatchFields) as SitePatch;
    validateUuid(organizationId);
    validateUuid(siteId);
    validateTextLimits(input, { name: 150 });
    validateTimezone(input.timezone);
    return this.database.withIdentityWrite(authUserId, async (tx) => {
      const org = await lockOrganizationForAdminWrite(tx, organizationId);
      if (!org) throw new NotFoundException('Organization not found');
      const [row] = await tx
        .update(sites)
        .set({ ...input, updatedAt: new Date() })
        .where(
          and(eq(sites.id, siteId), eq(sites.organizationId, organizationId)),
        )
        .returning();
      if (!row) throw new NotFoundException('Site not found');
      await this.audit.record(tx, {
        actorAuthUserId: authUserId,
        eventType: 'site.updated',
        organizationId,
        resourceType: 'site',
        resourceId: siteId,
        metadata: { changedFields: Object.keys(input).sort((a, b) => a.localeCompare(b)) },
      });
      return row;
    });
  }
}
