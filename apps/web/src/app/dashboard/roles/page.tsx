import { Suspense } from "react";
import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester, type CustomerApiRequester } from "@/lib/api/customer-api";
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
import { selectedRolesOrganization } from "./workspace";
import { ListRowsSkeleton } from "../_components/loading-skeletons";
import { WorkspaceShell } from "../_components/workspace-shell";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const MAX_OFFSET = 100_000;

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const PAGE_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-4 no-underline text-sm font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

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
    offset > MAX_OFFSET
  ) {
    return <RolesFailure failure="validation" />;
  }

  const readOnly = !canCreateRole(selection.organization);

  return (
    <WorkspaceShell
      organization={selection.organization}
      trail={[{ label: "Roles" }]}
    >
      <PageHeader
        actions={
          readOnly ? null : (
            <ActionLink emphasis="primary" href={roleCreateHref(selection.organizationId)} scroll={false}>
              Create role
            </ActionLink>
          )
        }
        description={
          readOnly
            ? "This organization is read-only, so roles cannot be created."
            : "Custom roles you define for this gym. A role starts with no permission, and a stored permission only grants access once its operation is implemented and activated for this deployment."
        }
        headingId="roles-heading"
        title="Roles"
      />

      <Suspense fallback={<ListRowsSkeleton label="Loading roles" />}>
        <RoleRows request={request} organizationId={selection.organizationId} offset={offset} />
      </Suspense>
    </WorkspaceShell>
  );
}

async function RoleRows({ request, organizationId, offset }: { request: CustomerApiRequester; organizationId: string; offset: number }) {
  const roles = await request<StaffRolePage>({
    path: `/staff-roles?limit=${LIMIT}&offset=${offset}`,
    organizationId: organizationId,
    validateResponse: staffRolePageResponseValidator(
      organizationId,
      LIMIT,
      offset,
    ),
  });
  if (!roles.ok) return <RolesFailure embedded failure={roles.failure} />;

  const byKey = new Map(roles.data.catalog.items.map((entry) => [entry.key, entry]));
  const next = roles.data.hasMore && offset <= MAX_OFFSET - LIMIT
    ? `${roleListHref(organizationId)}&offset=${offset + LIMIT}`
    : null;
  const previous =
    offset > 0
      ? `${roleListHref(organizationId)}&offset=${Math.max(0, offset - LIMIT)}`
      : null;

  return <>
    {roles.data.items.length === 0 ? (
      <EmptyState
        description="Roles you create for this gym appear here. Nothing is assigned to a staff member by creating a role."
        title="No custom roles yet"
      />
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
                  href={roleDetailHref(role.id, organizationId)}
                  prefetch={false}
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
        <Link prefetch={false} className={PAGE_LINK_CLASS} href={previous}>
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
        <Link prefetch={false} className={PAGE_LINK_CLASS} href={next}>
          Next page
        </Link>
      ) : null}
    </nav>
  </>;
}
