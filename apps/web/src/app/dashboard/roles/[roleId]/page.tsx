import Link from "next/link";

import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { RolesFailure } from "../_components/role-state";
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

const BACK_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export default async function RoleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ roleId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const [{ roleId }, query] = await Promise.all([params, searchParams]);
  const request = createCustomerApiRequester();
  const selection = await selectedRolesOrganization(
    query.organization,
    `/dashboard/roles/${encodeURIComponent(roleId)}`,
    request,
  );
  if ("failure" in selection) return <RolesFailure failure={selection.failure} />;
  if (!validUuid(roleId)) return <RolesFailure failure="not-found" />;

  const [role, catalog] = await Promise.all([
    request<StaffRoleDefinition>({
      path: `/staff-roles/${roleId.toLowerCase()}`,
      organizationId: selection.organizationId,
      validateResponse: staffRoleResponseValidator(selection.organizationId, roleId),
    }),
    loadRoleCatalog(selection.organizationId, request),
  ]);
  if (!role.ok) return <RolesFailure failure={role.failure} />;
  if (!catalog.ok) return <RolesFailure failure={catalog.failure} />;

  const byKey = new Map(catalog.data.items.map((entry) => [entry.key, entry]));
  const rolesHref = roleListHref(role.data.organizationId);

  return (
    <WorkspaceShell
      organization={selection.organization}
      trail={[{ label: "Roles", href: rolesHref }, { label: "Role details" }]}
    >
      <section aria-labelledby="role-detail-heading" className="flex flex-col gap-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
          {DASHBOARD_EYEBROW}
        </p>
        <h1
          className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
          id="role-detail-heading"
        >
          {role.data.name}
        </h1>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
          Role details
        </p>
      </section>

      <Card className="max-w-3xl gap-5 rounded-2xl p-5 sm:p-7">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Name" value={role.data.name} />
          <Detail label="Catalogue version" value={`v${role.data.catalogVersion}`} />
          <Detail label="Role id" value={role.data.id} />
          <Detail label="Created" value={role.data.createdAt} />
        </dl>

        <section aria-labelledby="stored-permissions-heading" className="flex flex-col gap-3">
          <h2
            className="text-lg font-semibold"
            id="stored-permissions-heading"
          >
            Stored permissions
          </h2>
          {role.data.permissions.length === 0 ? (
            <p className="text-sm leading-relaxed text-muted-foreground">
              This role stores no permission. It grants nothing.
            </p>
          ) : (
            <ul className="space-y-3">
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
                    className="rounded-xl border border-border bg-muted/40 p-4"
                    key={key}
                  >
                    <p className="font-medium text-foreground">
                      {permission?.label ?? key}
                    </p>
                    <p className="mt-1 break-all text-xs text-muted-foreground">
                      {key}
                    </p>
                    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                      {availability
                        ? permissionAvailabilityLabel(availability)
                        : "This key is not part of the current permission catalogue."}
                    </p>
                    {requirement ? (
                      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                        {requirement}
                      </p>
                    ) : null}
                    {permission?.limitation ? (
                      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                        {permission.limitation}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <p
          className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground"
          role="status"
        >
          A stored permission is a definition, not an active access grant. It only
          grants access once its operation is implemented and activated for this
          deployment, and no staff member is assigned to this role here.
        </p>

        <div>
          <Link className={BACK_LINK_CLASS} href={rolesHref}>
            Back to Roles
          </Link>
        </div>
      </Card>

      <RoleEditForm
        organizationId={role.data.organizationId}
        roleId={role.data.id}
        initialPermissions={role.data.permissions}
        catalog={catalog.data}
      />
    </WorkspaceShell>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">
        {label}
      </dt>
      <dd className="mt-1 break-words text-sm leading-relaxed text-foreground">
        {value}
      </dd>
    </div>
  );
}
