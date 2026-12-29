import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { membershipAnnouncementSummary } from '../announcements/announcement-summary.js';
import { isGrantablePermissionKey } from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { unreadPlatformNotifications } from '../notifications/notification-items.js';
import type { IdentityReadBudget } from '../database/database.service.js';
import { platformAdminEligibility } from '../platform-admin/platform-admin.service.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import type {
  ContextOrganization,
  ContextSite,
  MeContextResponse,
  OrganizationStatus,
} from './me-context.types.js';

@Injectable()
export class MeService {
  constructor(
    private readonly credentialGate: CredentialGateService,
    /**
     * Custom-role memberships are surfaced only while custom-role enforcement
     * is activated. With the default disabled state a custom membership is not
     * an operative access grant, so the workspace must not offer one — it stays
     * invisible exactly as an unrecognised role does today.
     */
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async getContext(user: AuthenticatedUser, budget?: IdentityReadBudget): Promise<MeContextResponse> {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      const [row] = await runObservedDatabaseTransaction('me_context', () =>
        tx.execute<ContextRow & { unreadNotifications: number | null }>(sql`
          SELECT ${platformAdminEligibility(user.id)} AS "platformAdmin",
            CASE WHEN ${platformAdminEligibility(user.id)} THEN ${unreadPlatformNotifications(user.id)} END AS "unreadNotifications",
            ${ownPhotoVersion(user.id)} AS "photoVersion",
            ${membershipProjection(user.id, this.rbacRollout)} AS memberships
        `),
      );
      if (!row) throw new Error('Missing staff context projection');

      return {
        user: contextUser(user, row.photoVersion),
        organizations: contextOrganizations(row.memberships, this.rbacRollout),
        platformAdmin: row.platformAdmin === true,
        ...(row.platformAdmin === true ? { unreadPlatformNotifications: row.unreadNotifications ?? 0 } : {}),
      };
    }, budget);
  }
}

export function contextUser(
  user: Pick<AuthenticatedUser, 'id' | 'email'>,
  photoVersion?: string | null,
): MeContextResponse['user'] {
  return {
    id: user.id,
    ...(user.email != null && user.email !== '' ? { email: user.email } : {}),
    ...(photoVersion ? { photoVersion } : {}),
  };
}

export function ownPhotoVersion(authUserId: string) {
  return sql`(SELECT photo.photo_version FROM private.account_photos AS photo WHERE photo.auth_user_id = ${authUserId})`;
}

export function membershipProjection(
  authUserId: string,
  rollout: RbacRolloutState,
  organizationId?: string,
  withAnnouncementSummary = false,
) {
  return sql`COALESCE((
              SELECT jsonb_agg(jsonb_build_object(${withAnnouncementSummary
                ? sql`'announcementSummary', ${membershipAnnouncementSummary()},`
                : sql``}
                'id', o.id, 'name', o.name, 'logoVersion', o.logo_version, 'status', o.status, 'role', m.role,
                'customRoleId', m.custom_role_id, 'customRoleName', r.name,
                'permissions', ARRAY(
                  SELECT p.permission_key FROM app.staff_role_permissions AS p
                  WHERE p.staff_role_id = m.custom_role_id
                ),
                'sites', COALESCE((
                  SELECT jsonb_agg(jsonb_build_object(
                    'id', s.id, 'name', s.name, 'timezone', s.timezone
                  ) ORDER BY s.name)
                  FROM app.sites AS s
                  WHERE s.organization_id = o.id AND (
                    (m.role = 'owner' AND o.status <> 'provisioning')
                    OR (o.status = 'active' AND (
                      m.role = 'manager' OR (
                        (m.role IS NULL OR m.role NOT IN ('owner', 'manager'))
                        AND r.name IS NOT NULL AND ${rollout.customRolesEnabled}
                      )
                    ) AND EXISTS (
                      SELECT 1 FROM app.site_assignments AS a
                      WHERE a.staff_membership_id = m.id
                        AND a.site_id = s.id AND a.revoked_at IS NULL
                    ))
                  )
                ), '[]'::jsonb),
                'cashPinRequired', COALESCE(cs.cash_pin_required, false),
                'hasCashPin', EXISTS (
                  SELECT 1 FROM private.staff_cash_pins AS pin
                  WHERE pin.organization_id = o.id AND pin.auth_user_id = ${authUserId}
                )
              ))
              FROM app.staff_memberships AS m
              JOIN app.organizations AS o ON o.id = m.organization_id
              LEFT JOIN app.staff_roles AS r ON r.id = m.custom_role_id
              LEFT JOIN app.organization_cash_settings AS cs ON cs.organization_id = o.id
              WHERE m.auth_user_id = ${authUserId} AND m.revoked_at IS NULL
                ${organizationId === undefined ? sql`` : sql`AND m.organization_id = ${organizationId}`}
            ), '[]'::jsonb)`;
}

function visibleMemberships(authUserId: string, rollout: RbacRolloutState) {
  return sql`FROM app.staff_memberships AS m
              JOIN app.organizations AS o ON o.id = m.organization_id
              LEFT JOIN app.staff_roles AS r ON r.id = m.custom_role_id
              WHERE m.auth_user_id = ${authUserId} AND m.revoked_at IS NULL
                AND o.status IN ('provisioning', 'active', 'suspended')
                AND (m.role IN ('owner', 'manager') OR (
                  m.custom_role_id IS NOT NULL AND r.name IS NOT NULL
                  AND ${rollout.customRolesEnabled}
                ))`;
}

export function visibleMembershipCount(authUserId: string, rollout: RbacRolloutState) {
  return sql`(SELECT count(*)::int ${visibleMemberships(authUserId, rollout)})`;
}

export function visibleMembershipEntrySummary(authUserId: string, rollout: RbacRolloutState) {
  return sql`(SELECT jsonb_build_object(
                'organizationCount', count(*)::int,
                'first', (array_agg(jsonb_build_object('id', o.id, 'status', o.status, 'role', m.role) ORDER BY o.id))[1]
              )
              ${visibleMemberships(authUserId, rollout)})`;
}

export function contextOrganizations(
  memberships: ContextRow['memberships'],
  rollout: RbacRolloutState,
): ContextOrganization[] {
  const organizations: ContextOrganization[] = [];
  for (const membership of memberships) {
    if (!isOrganizationStatus(membership.status)) continue;

    const { id, name, logoVersion, status, sites, cashPinRequired, hasCashPin } = membership;
    const organization = {
      id, name, ...(logoVersion ? { logoVersion } : {}), status, sites, cashPinRequired: cashPinRequired === true,
      hasCashPin: hasCashPin === true,
    };
    const legacyRole = legacyRoleOf(membership.role);
    if (legacyRole !== null) {
      organizations.push({ ...organization, role: legacyRole });
    } else if (
      rollout.customRolesEnabled &&
      typeof membership.customRoleId === 'string' &&
      typeof membership.customRoleName === 'string'
    ) {
      organizations.push({
        ...organization,
        role: 'custom',
        customRole: {
          id: membership.customRoleId,
          name: membership.customRoleName,
          permissions: membership.permissions
            .filter(isGrantablePermissionKey)
            .filter((key) => rollout.isActionEnabled(key))
            .sort((a, b) => a.localeCompare(b)),
        },
      });
    }
  }
  return organizations.sort((a, b) => a.name.localeCompare(b.name));
}

export type ContextRow = {
  platformAdmin: boolean;
  photoVersion?: string | null;
  memberships: {
    id: string;
    name: string;
    logoVersion?: string | null;
    status: string;
    role: string | null;
    customRoleId: string | null;
    customRoleName: string | null;
    permissions: string[];
    sites: ContextSite[];
    cashPinRequired: boolean;
    hasCashPin: boolean;
    announcementSummary?: unknown;
  }[];
};

function legacyRoleOf(value: string | null): 'owner' | 'manager' | null {
  return value === 'owner' || value === 'manager' ? value : null;
}

function isOrganizationStatus(value: string): value is OrganizationStatus {
  return (
    value === 'provisioning' || value === 'active' || value === 'suspended'
  );
}
