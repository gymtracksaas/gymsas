import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { RolesFailure, RolesShell } from "./_components/role-state";
import {
  canCreateRole,
  permissionAvailability,
  permissionAvailabilityLabel,
  roleCreateHref,
  roleDetailHref,
  roleListHref,
  staffRolePageResponseValidator,
  type StaffRolePage,
} from "./contracts";
import { loadRoleCatalog, selectedRolesOrganization } from "./workspace";

export const dynamic = "force-dynamic";
const LIMIT = 25;

interface SearchParams {
  organization?: string | string[];
  offset?: string | string[];
}

export default async function RolesPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const selection = await selectedRolesOrganization(
    params.organization,
    "/dashboard/roles",
  );
  if ("failure" in selection) return <RolesFailure failure={selection.failure} />;

  const offsetRaw = typeof params.offset === "string" ? params.offset : "0";
  const offset = /^\d+$/.test(offsetRaw) ? Number(offsetRaw) : -1;
  if (
    (params.offset !== undefined && typeof params.offset !== "string") ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 100000
  ) {
    return <RolesFailure failure="validation" />;
  }

  const [roles, catalog] = await Promise.all([
    requestCustomerApi<StaffRolePage>({
      path: `/staff-roles?limit=${LIMIT}&offset=${offset}`,
      organizationId: selection.organizationId,
      validateResponse: staffRolePageResponseValidator(
        selection.organizationId,
        LIMIT,
        offset,
      ),
    }),
    loadRoleCatalog(selection.organizationId),
  ]);
  if (!roles.ok) return <RolesFailure failure={roles.failure} />;
  if (!catalog.ok) return <RolesFailure failure={catalog.failure} />;

  const byKey = new Map(catalog.data.items.map((entry) => [entry.key, entry]));
  const readOnly = !canCreateRole(selection.organization);
  const next = roles.data.hasMore
    ? `${roleListHref(selection.organizationId)}&offset=${offset + LIMIT}`
    : null;
  const previous =
    offset > 0
      ? `${roleListHref(selection.organizationId)}&offset=${Math.max(0, offset - LIMIT)}`
      : null;

  return (
    <RolesShell organizationId={selection.organizationId} title="Roles">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-2xl text-sm leading-relaxed text-slate-300">
          {readOnly
            ? "This organization is read-only, so roles cannot be created."
            : "Custom roles you define for this gym. A role starts with no permission, and a stored permission only grants access once its operation is implemented and activated for this deployment."}
        </p>
        {readOnly ? null : (
          <ActionLink emphasis="primary" href={roleCreateHref(selection.organizationId)}>
            Create role
          </ActionLink>
        )}
      </div>

      {roles.data.items.length === 0 ? (
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <h2 className="text-lg font-semibold">No custom roles yet</h2>
          <p className="mt-2 text-sm text-slate-300">
            Roles you create for this gym appear here. Nothing is assigned to a staff
            member by creating a role.
          </p>
        </section>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
          <ul className="divide-y divide-slate-800">
            {roles.data.items.map((role) => (
              <li className="p-4" key={role.id}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium">{role.name}</p>
                    <p className="mt-1 break-all text-sm text-slate-400">
                      {role.permissions.length === 0
                        ? "No permission stored"
                        : `${role.permissions.length} permission(s) stored`}{" "}
                      · catalogue v{role.catalogVersion}
                    </p>
                  </div>
                  <Link
                    className="text-sm font-semibold text-emerald-300 underline"
                    href={roleDetailHref(role.id, selection.organizationId)}
                  >
                    View role
                  </Link>
                </div>
                {role.permissions.length === 0 ? null : (
                  <ul className="mt-3 flex flex-wrap gap-2">
                    {role.permissions.map((key) => {
                      const permission = byKey.get(key);
                      const availability = permission
                        ? permissionAvailability(permission)
                        : null;
                      return (
                        <li
                          className="rounded-full border border-slate-700 px-3 py-1 text-xs text-slate-300"
                          key={key}
                        >
                          {permission?.label ?? key}
                          {availability ? (
                            <span className="ml-2 text-slate-400">
                              {permissionAvailabilityLabel(availability)}
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}

      <nav aria-label="Role pages" className="flex justify-between">
        {previous ? (
          <Link className="text-emerald-300 underline" href={previous}>
            Previous page
          </Link>
        ) : (
          <span />
        )}
        <span className="text-sm text-slate-400">
          Showing {offset + (roles.data.items.length ? 1 : 0)}–
          {offset + roles.data.items.length}
        </span>
        {next ? (
          <Link className="text-emerald-300 underline" href={next}>
            Next page
          </Link>
        ) : null}
      </nav>
    </RolesShell>
  );
}
