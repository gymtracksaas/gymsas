import Link from "next/link";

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

const BACK_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-4 no-underline text-sm font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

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
      trail={[{ label: "Rôles", href: rolesHref }, { label: "Détails du rôle" }]}
    >
      <section aria-labelledby="role-detail-heading" className="flex flex-col gap-3">
        <h1
          className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
          id="role-detail-heading"
        >
          {role.data.name}
        </h1>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
          Détails du rôle
        </p>
      </section>

      <Card className="max-w-3xl gap-5 rounded-2xl p-5 sm:p-7">
        <dl className="grid gap-4 sm:grid-cols-2">
          <Detail label="Nom" value={role.data.name} />
          <Detail label="Créé le" value={created} />
        </dl>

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
            <ul className="space-y-3">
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
                    className="rounded-xl border border-border bg-muted/40 p-4"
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

        <div>
          <Link className={BACK_LINK_CLASS} href={rolesHref} prefetch={false}>
            Retour aux rôles
          </Link>
        </div>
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
