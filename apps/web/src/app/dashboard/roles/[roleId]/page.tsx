import Link from "next/link";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { RolesFailure, RolesShell } from "../_components/role-state";
import { RoleEditForm } from "../_components/role-edit-form";
import {
  permissionAvailability,
  permissionAvailabilityLabel,
  permissionRequirementLabel,
  roleListHref,
  staffRoleResponseValidator,
  validUuid,
  type StaffRoleDefinition,
} from "../contracts";
import { loadRoleCatalog, selectedRolesOrganization } from "../workspace";

export const dynamic = "force-dynamic";

export default async function RoleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ roleId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const [{ roleId }, query] = await Promise.all([params, searchParams]);
  const selection = await selectedRolesOrganization(
    query.organization,
    `/dashboard/roles/${encodeURIComponent(roleId)}`,
  );
  if ("failure" in selection) return <RolesFailure failure={selection.failure} />;
  if (!validUuid(roleId)) return <RolesFailure failure="not-found" />;

  const [role, catalog] = await Promise.all([
    requestCustomerApi<StaffRoleDefinition>({
      path: `/staff-roles/${roleId.toLowerCase()}`,
      organizationId: selection.organizationId,
      validateResponse: staffRoleResponseValidator(selection.organizationId, roleId),
    }),
    loadRoleCatalog(selection.organizationId),
  ]);
  if (!role.ok) return <RolesFailure failure={role.failure} />;
  if (!catalog.ok) return <RolesFailure failure={catalog.failure} />;

  const byKey = new Map(catalog.data.items.map((entry) => [entry.key, entry]));

  return (
    <RolesShell organizationId={role.data.organizationId} title={role.data.name}>
      <div className="max-w-3xl rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
        <p className="text-sm text-slate-300">Role details</p>
        <dl className="mt-5 grid gap-4 sm:grid-cols-2">
          <Detail label="Name" value={role.data.name} />
          <Detail label="Catalogue version" value={`v${role.data.catalogVersion}`} />
          <Detail label="Role id" value={role.data.id} />
          <Detail label="Created" value={role.data.createdAt} />
        </dl>

        <h2 className="mt-7 text-lg font-semibold">Stored permissions</h2>
        {role.data.permissions.length === 0 ? (
          <p className="mt-2 text-sm text-slate-300">
            This role stores no permission. It grants nothing.
          </p>
        ) : (
          <ul className="mt-3 space-y-3">
            {role.data.permissions.map((key) => {
              const permission = byKey.get(key);
              const availability = permission
                ? permissionAvailability(permission)
                : null;
              const requirement = permission
                ? permissionRequirementLabel(permission)
                : null;
              return (
                <li
                  className="rounded-xl border border-slate-800 bg-slate-950 p-4"
                  key={key}
                >
                  <p className="font-medium">{permission?.label ?? key}</p>
                  <p className="mt-1 break-all text-xs text-slate-400">{key}</p>
                  <p className="mt-2 text-sm text-slate-300">
                    {availability
                      ? permissionAvailabilityLabel(availability)
                      : "This key is not part of the current permission catalogue."}
                  </p>
                  {requirement ? (
                    <p className="mt-1 text-sm text-slate-300">{requirement}</p>
                  ) : null}
                  {permission?.limitation ? (
                    <p className="mt-1 text-sm text-slate-300">
                      {permission.limitation}
                    </p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}

        <p
          className="mt-6 rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100"
          role="status"
        >
          A stored permission is a definition, not an active access grant. It only
          grants access once its operation is implemented and activated for this
          deployment, and no staff member is assigned to this role here.
        </p>

        <RoleEditForm organizationId={role.data.organizationId} roleId={role.data.id}
          initialPermissions={role.data.permissions} catalog={catalog.data} />

        <div className="mt-7">
          <Link
            className="rounded-lg border border-slate-700 px-4 py-2.5"
            href={roleListHref(role.data.organizationId)}
          >
            Back to Roles
          </Link>
        </div>
      </div>
    </RolesShell>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">
        {label}
      </dt>
      <dd className="mt-1 break-words text-sm text-slate-100">{value}</dd>
    </div>
  );
}
