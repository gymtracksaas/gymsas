import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { RolesFailure } from "./_components/role-state";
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
import { WorkspaceShell } from "../_components/workspace-shell";

export const dynamic = "force-dynamic";
const LIMIT = 25;

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const PAGE_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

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
  const request = createCustomerApiRequester();
  const selection = await selectedRolesOrganization(
    params.organization,
    "/dashboard/roles",
    request,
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
    request<StaffRolePage>({
      path: `/staff-roles?limit=${LIMIT}&offset=${offset}`,
      organizationId: selection.organizationId,
      validateResponse: staffRolePageResponseValidator(
        selection.organizationId,
        LIMIT,
        offset,
      ),
    }),
    loadRoleCatalog(selection.organizationId, request),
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
    <WorkspaceShell
      organization={selection.organization}
      trail={[{ label: "Roles" }]}
    >
      <section aria-labelledby="roles-heading" className="flex flex-col gap-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
          {DASHBOARD_EYEBROW}
        </p>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <h1
              className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
              id="roles-heading"
            >
              Roles
            </h1>
            <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
              {readOnly
                ? "This organization is read-only, so roles cannot be created."
                : "Custom roles you define for this gym. A role starts with no permission, and a stored permission only grants access once its operation is implemented and activated for this deployment."}
            </p>
          </div>
          {readOnly ? null : (
            <ActionLink emphasis="primary" href={roleCreateHref(selection.organizationId)} scroll={false}>
              Create role
            </ActionLink>
          )}
        </div>
      </section>

      {roles.data.items.length === 0 ? (
        <Card className="gap-2 rounded-2xl p-6">
          <h2 className="text-lg font-semibold">No custom roles yet</h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            Roles you create for this gym appear here. Nothing is assigned to a staff
            member by creating a role.
          </p>
        </Card>
      ) : (
        <Card className="gap-0 overflow-hidden rounded-2xl p-0">
          <ul className="divide-y divide-border">
            {roles.data.items.map((role) => (
              <li className="px-5 py-4" key={role.id}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-medium break-words">{role.name}</p>
                    <p className="mt-1 text-sm break-words text-muted-foreground">
                      {role.permissions.length === 0
                        ? "No permission stored"
                        : `${role.permissions.length} permission(s) stored`}{" "}
                      · catalogue v{role.catalogVersion}
                    </p>
                  </div>
                  <Link
                    className={LINK_CLASS}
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
                          className="rounded-full border border-border bg-muted/40 px-3 py-1 text-xs text-foreground"
                          key={key}
                        >
                          {permission?.label ?? key}
                          {availability ? (
                            <span className="ml-2 text-muted-foreground">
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
        </Card>
      )}

      <nav aria-label="Role pages" className="flex flex-wrap items-center justify-between gap-3">
        {previous ? (
          <Link className={PAGE_LINK_CLASS} href={previous}>
            Previous page
          </Link>
        ) : (
          <span />
        )}
        <span className="text-sm text-muted-foreground">
          Showing {offset + (roles.data.items.length ? 1 : 0)}–
          {offset + roles.data.items.length}
        </span>
        {next ? (
          <Link className={PAGE_LINK_CLASS} href={next}>
            Next page
          </Link>
        ) : null}
      </nav>
    </WorkspaceShell>
  );
}
