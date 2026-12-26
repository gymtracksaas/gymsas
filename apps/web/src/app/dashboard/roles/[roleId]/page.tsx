
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { RolesFailure } from "../_components/role-state";
import { RoleEditForm } from "../_components/role-edit-form";
import {
  permissionAvailability,
  permissionAvailabilityLabel,
  permissionCountLabel,
  permissionRequirementLabel,
  roleListHref,
  staffRoleDetailResponseValidator,
  UNKNOWN_PERMISSION_LABEL,
  validUuid,
  type StaffRoleDetail,
} from "../contracts";
import { selectedOwnerRead } from "@/app/dashboard/_lib/selected-organization";

export const dynamic = "force-dynamic";

export default async function RoleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ roleId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const [{ roleId }, query] = await Promise.all([params, searchParams]);
  const request = createCustomerApiRequester();
  const selection = await selectedOwnerRead(
    query.organization,
    `/dashboard/roles/${encodeURIComponent(roleId)}`,
    request,
    (organizationId) => validUuid(roleId) ? request<StaffRoleDetail>({
      path: `/staff-roles/${roleId.toLowerCase()}`,
      organizationId,
      validateResponse: staffRoleDetailResponseValidator(organizationId, roleId),
    }) : Promise.resolve({ ok: false as const, failure: "not-found" as const }),
  );
  if ("failure" in selection) {
    if (selection.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(query.organization, request, selection);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="roles" title="Rôles indisponibles" />;
      }
    }
    return <RolesFailure failure={selection.failure} />;
  }
  const role = selection.result;

  const byKey = new Map(role.data.catalog.items.map((entry) => [entry.key, entry]));
  const labels = new Map(role.data.catalog.items.map(({ key, label }) => [key, label]));
  const created = formatSiteDateTime(role.data.createdAt, selection.organization.sites[0]?.timezone ?? MOROCCO_TIME_ZONE);
  const rolesHref = roleListHref(role.data.organizationId);

  return (
    <WorkspaceShell
      organization={selection.organization}
      workspace={selection.result.workspace}
    >
      <PageHeader
        back={{ href: rolesHref, label: "Retour aux rôles" }}
        description={`Créé le ${created}`}
        headingId="role-detail-heading"
        title={role.data.name}
      />

      <Card className="max-w-3xl gap-5 rounded-2xl p-5 sm:p-6">
        <section aria-labelledby="role-permissions-heading" className="flex flex-col gap-3">
          <h2
            className="text-lg font-semibold"
            id="role-permissions-heading"
          >
            Autorisations
          </h2>
          {role.data.permissions.length === 0 ? (
            <p className="text-sm leading-relaxed text-muted-foreground">
              {permissionCountLabel(0)}
            </p>
          ) : (
            <ul className="divide-y divide-border">
              {role.data.permissions.map((key) => {
                const permission = byKey.get(key);
                const availability = permission
                  ? permissionAvailability(permission)
                  : null;
                const requirement = permission
                  ? permissionRequirementLabel(permission, labels)
                  : null;
                return (
                  <li
                    className="py-4 first:pt-0 last:pb-0"
                    key={key}
                  >
                    <p className="font-medium text-foreground">
                      {permission?.label ?? UNKNOWN_PERMISSION_LABEL}
                    </p>
                    {permission?.explanation ? (
                      <p className="mt-1 text-sm leading-relaxed text-foreground/80">
                        {permission.explanation}
                      </p>
                    ) : null}
                    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                      {availability
                        ? permissionAvailabilityLabel(availability)
                        : "Elle ne donne aucun accès."}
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
      </Card>

      <RoleEditForm
        organizationId={role.data.organizationId}
        roleId={role.data.id}
        initialPermissions={role.data.permissions}
        catalog={role.data.catalog}
        sites={selection.organization.sites}
      />
    </WorkspaceShell>
  );
}
