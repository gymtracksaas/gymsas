import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { gymSubscriptionSection } from '../gym-subscriptions/gym-subscription-reads.js';
import { isUniqueViolation } from '../database/unique-violation.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { sites } from '../database/schema/sites.schema.js';
import { PlatformAdminDenied, PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import { AdminAuditService } from './admin-audit.service.js';
import { lockOrganizationForAdminWrite } from './organization-write-lock.js';
import { organizationReadiness } from './organization-readiness.js';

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

function invalidTimezone() {
  return new BadRequestException({
    statusCode: 400,
    error: 'Bad Request',
    code: 'INVALID_TIMEZONE',
    message: 'Invalid timezone',
  });
}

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
      throw key === 'timezone'
        ? invalidTimezone()
        : new BadRequestException(`Invalid ${key}`);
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
  if (typeof value !== 'string' || value.length > 50) throw invalidTimezone();
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
  } catch {
    throw invalidTimezone();
  }
}

async function assertSupportedTimezone(tx: DatabaseTransaction, zone: unknown) {
  if (zone === undefined) return;
  validateTimezone(zone);
  const match = await tx.execute(
    sql`SELECT 1 FROM pg_catalog.pg_timezone_names WHERE name = ${zone}`,
  );
  if (match.length === 0) throw invalidTimezone();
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

@Injectable()
export class AdminProvisioningService {
  private directoryReadinessVerified = false;
  private workspaceReadinessVerified = false;

  constructor(
    database: DatabaseService,
    private readonly audit: AdminAuditService,
    private readonly platformAdmins: PlatformAdminService,
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  listOrganizations(user: AuthenticatedUser) {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      return tx.select().from(organizations).orderBy(organizations.name);
    });
  }

  async listOrganizationSummaries(
    user: AuthenticatedUser,
    {
      page: pageInput,
      query,
      status,
      subscription,
    }: { page?: unknown; query?: unknown; status?: unknown; subscription?: unknown },
  ) {
    return this.credentialGate.withAllowedIdentityRead(
      user,
      async (tx) => {
        if (!(await this.platformAdmins.isEligible(tx, user.id))) {
          throw new PlatformAdminDenied('Platform Admin access required');
        }
        const page =
          pageInput === undefined
            ? 1
            : typeof pageInput === 'string' && /^[1-9][0-9]*$/.test(pageInput)
              ? Number(pageInput)
              : Number.NaN;
        if (
          !Number.isSafeInteger(page) ||
          page < 1 ||
          page > MAX_ORGANIZATION_PAGE
        )
          throw new BadRequestException('Invalid page');
        if (
          query !== undefined &&
          (typeof query !== 'string' ||
            query.length > 150 ||
            query.includes('\0'))
        )
          throw new BadRequestException('Invalid organization search');
        if (
          status !== undefined &&
          status !== 'provisioning' &&
          status !== 'active' &&
          status !== 'suspended'
        )
          throw new BadRequestException('Invalid lifecycle status');
        if (
          subscription !== undefined &&
          subscription !== 'trial' &&
          subscription !== 'active' &&
          subscription !== 'ending_soon' &&
          subscription !== 'expired' &&
          subscription !== 'suspended'
        )
          throw new BadRequestException('Invalid subscription filter');

        const search = query?.trim();
        const limit = 20;
        const subscriptionPredicate =
          subscription === undefined
            ? undefined
            : subscription === 'suspended'
              ? eq(organizations.status, 'suspended')
              : sql`(
                  ${organizations.status} <> 'suspended'
                  AND EXISTS (
                    SELECT 1 FROM private.gym_subscription(${organizations.id}) AS sub
                    WHERE sub.state = ${subscription}
                  )
                )`;
        const organizationsPage = await tx
          .select()
          .from(organizations)
          .where(
            and(
              status === undefined
                ? undefined
                : eq(organizations.status, status),
              subscriptionPredicate,
              search
                ? sql`(
            strpos(lower(${organizations.name}), lower(${search})) = 1
            OR strpos(lower(${organizations.slug}), lower(${search})) = 1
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
        await this.ensureDirectoryReadiness(tx);
        if (rows.length === 0) return { page, hasMore, items: [] };
        const ids = rows.map((row) => row.id);
        await tx.execute(
          sql`SELECT set_config('gymtrack.admin_directory_organization_ids', ${JSON.stringify(ids)}, true)`,
        );
        const idList = sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        );
        const directoryRows = await tx.execute<{
          organizationId: string;
          siteCount: number;
          activeOwnerCount: number;
          ownerName: string | null;
          memberCount: number | null;
          lastActivityAt: string | Date | null;
          subscriptionId: string | null;
          planName: string | null;
          subscriptionState: string | null;
          subscriptionTrial: boolean | null;
          convertedOn: string | null;
          memberLimit: number | null;
          subscriptionStartsAt: string | Date | null;
          subscriptionEndsAt: string | Date | null;
          invitationId: string | null;
          targetEmail: string | null;
          targetRole: string | null;
          expiresAt: string | Date | null;
          createdAt: string | Date | null;
        }>(sql`
        WITH latest_invitation AS (
          SELECT DISTINCT ON (organization_id)
            organization_id, id, target_email, target_role, expires_at, created_at
          FROM private.staff_invitations
          WHERE organization_id IN (${idList})
            AND target_role = 'owner'
            AND consumed_at IS NULL
            AND revoked_at IS NULL
            AND expires_at > now()
          ORDER BY organization_id, created_at DESC, id DESC
        )
        SELECT o.id AS "organizationId",
          (SELECT count(*)::int FROM app.sites s
            WHERE s.organization_id = o.id) AS "siteCount",
          (SELECT count(*)::int FROM app.staff_memberships m
            WHERE m.organization_id = o.id
              AND m.role = 'owner' AND m.revoked_at IS NULL) AS "activeOwnerCount",
          (SELECT m.display_name FROM app.staff_memberships m
            WHERE m.organization_id = o.id
              AND m.role = 'owner' AND m.revoked_at IS NULL
            ORDER BY m.created_at ASC, m.id ASC
            LIMIT 1) AS "ownerName",
          COALESCE(u.member_count, 0)::int AS "memberCount",
          u.last_activity_at::text AS "lastActivityAt",
          sub.subscription_id AS "subscriptionId",
          sub.plan_name AS "planName",
          sub.state AS "subscriptionState",
          sub.is_trial AS "subscriptionTrial",
          CASE WHEN NOT sub.is_trial THEN private.trial_conversion(sub.subscription_id)::text END AS "convertedOn",
          sub.member_limit AS "memberLimit",
          sub.starts_at::text AS "subscriptionStartsAt",
          sub.ends_at::text AS "subscriptionEndsAt",
          i.id AS "invitationId",
          i.target_email AS "targetEmail",
          i.target_role AS "targetRole",
          i.expires_at AS "expiresAt",
          i.created_at AS "createdAt"
        FROM (SELECT unnest(ARRAY[${idList}]::uuid[]) AS id) o
        LEFT JOIN latest_invitation i ON i.organization_id = o.id
        LEFT JOIN private.admin_organization_usage_metrics(ARRAY[${idList}]::uuid[]) u ON u.organization_id = o.id
        LEFT JOIN LATERAL private.gym_subscription(o.id) sub ON true
      `);
        const directory = new Map(
          directoryRows.map((item) => [item.organizationId, item]),
        );
        return {
          page,
          hasMore,
          items: rows.map((organization) => {
            const entry = directory.get(organization.id);
            const invitation = entry?.invitationId
              ? {
                  id: entry.invitationId,
                  targetEmail: entry.targetEmail as string,
                  targetRole: entry.targetRole as string,
                  expiresAt: new Date(entry.expiresAt as string | Date),
                  createdAt: new Date(entry.createdAt as string | Date),
                }
              : null;
            const currentSubscription = entry?.subscriptionId
              ? {
                  id: entry.subscriptionId,
                  planName: entry.planName as string,
                  state: entry.subscriptionState as string,
                  trial: Boolean(entry.subscriptionTrial),
                  convertedOn: entry.convertedOn ?? null,
                  memberLimit: entry.memberLimit === null || entry.memberLimit === undefined
                    ? null
                    : Number(entry.memberLimit),
                  startsAt: new Date(entry.subscriptionStartsAt as string | Date).toISOString(),
                  endsAt: entry.subscriptionEndsAt
                    ? new Date(entry.subscriptionEndsAt).toISOString()
                    : null,
                }
              : null;
            return {
              organization,
              readiness: organizationReadiness(
                Number(entry?.siteCount ?? 0),
                Number(entry?.activeOwnerCount ?? 0),
              ),
              invitations: invitation ? [invitation] : [],
              ownerName: entry?.ownerName ?? null,
              memberCount: Number(entry?.memberCount ?? 0),
              lastActivityAt: entry?.lastActivityAt
                ? new Date(entry.lastActivityAt).toISOString()
                : null,
              subscription: currentSubscription,
            };
          }),
        };
      },
      undefined,
      'repeatable read',
    );
  }

  private async ensureDirectoryReadiness(tx: DatabaseTransaction) {
    if (this.directoryReadinessVerified) return;
    const policy = await tx.execute(sql`
      SELECT 1 FROM pg_catalog.pg_policies
      WHERE schemaname = 'app' AND tablename = 'staff_memberships'
        AND policyname = 'admin_directory_owner_readiness_select'
    `);
    if (policy.length !== 1)
      throw new ServiceUnavailableException(
        'Organization summary unavailable',
      );
    this.directoryReadinessVerified = true;
  }

  private async ensureWorkspaceReadiness(tx: DatabaseTransaction) {
    if (this.workspaceReadinessVerified) return;
    const policy = await tx.execute(sql`
      SELECT 1 FROM pg_catalog.pg_policies
      WHERE schemaname = 'app' AND tablename = 'staff_memberships'
        AND policyname = 'admin_active_owner_readiness_select'
    `);
    if (policy.length !== 1)
      throw new ServiceUnavailableException(
        'Organization workspace unavailable',
      );
    this.workspaceReadinessVerified = true;
  }

  async getOrganizationWorkspace(
    user: AuthenticatedUser,
    organizationId: string,
  ) {
    return this.credentialGate.withAllowedIdentityRead(
      user,
      async (tx) => {
        if (!(await this.platformAdmins.isEligible(tx, user.id))) {
          throw new PlatformAdminDenied('Platform Admin access required');
        }
        validateUuid(organizationId);
        const [organization] = await tx
          .select()
          .from(organizations)
          .where(eq(organizations.id, organizationId));
        if (!organization) throw new NotFoundException('Organization not found');
        const organizationSites = await tx
          .select()
          .from(sites)
          .where(eq(sites.organizationId, organizationId))
          .orderBy(sites.name);
        await this.ensureWorkspaceReadiness(tx);
        await tx.execute(
          sql`SELECT set_config('gymtrack.admin_readiness_organization_id', ${organizationId}, true)`,
        );
        const [readiness] = await tx.execute<{
          activeOwnerCount: number;
          invitationId: string | null;
          targetEmail: string | null;
          targetRole: string | null;
          expiresAt: string | Date | null;
          createdAt: string | Date | null;
          suspensionReason: string | null;
          suspensionSuspendedAt: string | Date | null;
          suspensionSuspendedBy: string | null;
        }>(sql`
          SELECT
            (SELECT count(*)::int FROM app.staff_memberships
              WHERE organization_id = ${organizationId}
                AND role = 'owner' AND revoked_at IS NULL) AS "activeOwnerCount",
            i.id AS "invitationId",
            i.target_email AS "targetEmail",
            i.target_role AS "targetRole",
            i.expires_at AS "expiresAt",
            i.created_at AS "createdAt",
            s.reason AS "suspensionReason",
            s.suspended_at AS "suspensionSuspendedAt",
            s.suspended_by AS "suspensionSuspendedBy"
          FROM (SELECT 1) AS anchor
          LEFT JOIN LATERAL (
            SELECT id, target_email, target_role, expires_at, created_at
            FROM private.staff_invitations
            WHERE organization_id = ${organizationId}
              AND target_role = 'owner'
              AND consumed_at IS NULL
              AND revoked_at IS NULL
              AND expires_at > now()
            LIMIT 1
          ) i ON true
          LEFT JOIN LATERAL private.admin_gym_suspension(${organizationId}::uuid) s ON true
        `);
        const invitations = readiness?.invitationId
          ? [{
              id: readiness.invitationId,
              targetEmail: readiness.targetEmail as string,
              targetRole: readiness.targetRole as string,
              expiresAt: new Date(readiness.expiresAt as string | Date),
              createdAt: new Date(readiness.createdAt as string | Date),
            }]
          : [];
        const subscription = await gymSubscriptionSection(tx, organizationId);
        const suspension = readiness?.suspensionSuspendedAt
          ? {
              reason: readiness.suspensionReason ?? null,
              suspendedAt: new Date(readiness.suspensionSuspendedAt),
              suspendedBy: readiness.suspensionSuspendedBy ?? null,
            }
          : null;
        return {
          organization,
          subscription,
          sites: organizationSites,
          readiness: organizationReadiness(
            organizationSites.length,
            Number(readiness?.activeOwnerCount ?? 0),
          ),
          invitations,
          suspension,
        };
      },
      undefined,
      'repeatable read',
    );
  }

  async getOrganization(user: AuthenticatedUser, organizationId: string) {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(organizationId);
      const [row] = await tx
        .select()
        .from(organizations)
        .where(eq(organizations.id, organizationId));
      if (!row) throw new NotFoundException('Organization not found');
      return row;
    });
  }

  async createOrganization(user: AuthenticatedUser, body: unknown) {
    try {
      return await this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
        if (!(await this.platformAdmins.isEligible(tx, user.id))) {
          throw new PlatformAdminDenied('Platform Admin access required');
        }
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
        await assertSupportedTimezone(tx, input.timezone);
        if (typeof input.email === 'string' && !isValidEmail(input.email))
          throw new BadRequestException('Invalid email');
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
          actorAuthUserId: user.id,
          eventType: 'organization.created',
          organizationId: row.id,
          resourceType: 'organization',
          resourceId: row.id,
        });
        return row;
      });
    } catch (error) {
      if (isUniqueViolation(error))
        throw new ConflictException('Organization slug already exists');
      throw error;
    }
  }

  async updateOrganization(
    user: AuthenticatedUser,
    organizationId: string,
    body: unknown,
  ) {
    return this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      const input = validateObject(body, orgPatchFields) as OrgPatch;
      validateUuid(organizationId);
      validateTextLimits(input, { name: 150, phone: 30, email: 255 });
      validateCurrency(input.currency);
      await assertSupportedTimezone(tx, input.timezone);
      if (typeof input.email === 'string' && !isValidEmail(input.email))
        throw new BadRequestException('Invalid email');
      const current = await lockOrganizationForAdminWrite(tx, organizationId);
      if (!current) throw new NotFoundException('Organization not found');
      const [row] = await tx
        .update(organizations)
        .set({ ...input, updatedAt: new Date() })
        .where(eq(organizations.id, organizationId))
        .returning();
      await this.audit.record(tx, {
        actorAuthUserId: user.id,
        eventType: 'organization.updated',
        organizationId,
        resourceType: 'organization',
        resourceId: organizationId,
        metadata: { changedFields: Object.keys(input).sort((a, b) => a.localeCompare(b)) },
      });
      return row;
    });
  }

  async listSites(user: AuthenticatedUser, organizationId: string) {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(organizationId);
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

  async getSite(user: AuthenticatedUser, organizationId: string, siteId: string) {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      validateUuid(organizationId);
      validateUuid(siteId);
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

  async createSite(user: AuthenticatedUser, organizationId: string, body: unknown) {
    return this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      const input = validateSiteCreate(body);
      validateUuid(organizationId);
      const org = await lockOrganizationForAdminWrite(tx, organizationId);
      if (!org) throw new NotFoundException('Organization not found');
      if (org.status === 'provisioning')
        throw new ConflictException('The Owner must complete first-site onboarding');
      const timezone = input.timezone ?? org.timezone;
      await assertSupportedTimezone(tx, timezone);
      const [row] = await tx
        .insert(sites)
        .values({
          organizationId,
          name: input.name,
          timezone,
        })
        .returning();
      await this.audit.record(tx, {
        actorAuthUserId: user.id,
        eventType: 'site.created',
        organizationId,
        resourceType: 'site',
        resourceId: row.id,
      });
      return row;
    });
  }

  async updateSite(
    user: AuthenticatedUser,
    organizationId: string,
    siteId: string,
    body: unknown,
  ) {
    return this.credentialGate.withAllowedIdentityWrite(user, async (tx) => {
      if (!(await this.platformAdmins.isEligible(tx, user.id))) {
        throw new PlatformAdminDenied('Platform Admin access required');
      }
      const input = validateObject(body, sitePatchFields) as SitePatch;
      validateUuid(organizationId);
      validateUuid(siteId);
      validateTextLimits(input, { name: 150 });
      await assertSupportedTimezone(tx, input.timezone);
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
        actorAuthUserId: user.id,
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
