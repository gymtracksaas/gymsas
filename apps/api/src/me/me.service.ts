import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import { isGrantablePermissionKey } from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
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

  async getContext(user: AuthenticatedUser): Promise<MeContextResponse> {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      const [row] = await runObservedDatabaseTransaction('me_context', () =>
        tx.execute<ContextRow>(sql`
          SELECT ${platformAdminEligibility(user.id)} AS "platformAdmin",
            COALESCE((
              SELECT jsonb_agg(jsonb_build_object(
                'id', o.id, 'name', o.name, 'status', o.status, 'role', m.role,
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
                        AND r.name IS NOT NULL AND ${this.rbacRollout.customRolesEnabled}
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
                  WHERE pin.organization_id = o.id AND pin.auth_user_id = ${user.id}
                )
              ))
              FROM app.staff_memberships AS m
              JOIN app.organizations AS o ON o.id = m.organization_id
              LEFT JOIN app.staff_roles AS r ON r.id = m.custom_role_id
              LEFT JOIN app.organization_cash_settings AS cs ON cs.organization_id = o.id
              WHERE m.auth_user_id = ${user.id} AND m.revoked_at IS NULL
            ), '[]'::jsonb) AS memberships
        `),
      );
      if (!row) throw new Error('Missing staff context projection');

      const organizations: ContextOrganization[] = [];
      for (const membership of row.memberships) {
        if (!isOrganizationStatus(membership.status)) continue;

        const { id, name, status, sites, cashPinRequired, hasCashPin } = membership;
        const organization = {
          id, name, status, sites, cashPinRequired: cashPinRequired === true,
          hasCashPin: hasCashPin === true,
        };
        const legacyRole = legacyRoleOf(membership.role);
        if (legacyRole !== null) {
          organizations.push({ ...organization, role: legacyRole });
        } else if (
          this.rbacRollout.customRolesEnabled &&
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
                .filter((key) => this.rbacRollout.isActionEnabled(key))
                .sort((a, b) => a.localeCompare(b)),
            },
          });
        }
      }

      organizations.sort((a, b) => a.name.localeCompare(b.name));

      return {
        user:
          user.email != null && user.email !== ''
            ? { id: user.id, email: user.email }
            : { id: user.id },
        organizations,
        platformAdmin: row.platformAdmin === true,
      };
    });
  }
}

type ContextRow = {
  platformAdmin: boolean;
  memberships: {
    id: string;
    name: string;
    status: string;
    role: string | null;
    customRoleId: string | null;
    customRoleName: string | null;
    permissions: string[];
    sites: ContextSite[];
    cashPinRequired: boolean;
    hasCashPin: boolean;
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
