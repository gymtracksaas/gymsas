import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { createRoleAction } from "../actions";
import { RoleForm } from "../_components/role-form";
import { RolesFailure, RolesShell } from "../_components/role-state";
import { canCreateRole, roleListHref } from "../contracts";
import { loadRoleCatalog, selectedRolesOrganization } from "../workspace";

export const dynamic = "force-dynamic";

export default async function NewRolePage({
  searchParams,
}: {
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const params = await searchParams;
  const selection = await selectedRolesOrganization(
    params.organization,
    "/dashboard/roles/new",
  );
  if ("failure" in selection) return <RolesFailure failure={selection.failure} />;

  // Direct-URL guard: the form is only offered to an active Owner. The Server
  // Action re-checks the fresh context and the API re-resolves the live Owner
  // membership, so a permission or membership that was withdrawn after this
  // page rendered still fails truthfully on submit.
  if (!canCreateRole(selection.organization)) {
    const lead =
      selection.organization.status !== "active"
        ? "This organization is read-only while it is inactive, so roles cannot be created."
        : "Only the gym Owner can create roles.";
    return (
      <AppScreen
        eyebrow={APP_EYEBROW}
        title="Role creation is unavailable"
        lead={lead}
        width="wide"
      >
        <ActionLink
          emphasis="secondary"
          href={roleListHref(selection.organizationId)}
        >
          Back to Roles
        </ActionLink>
      </AppScreen>
    );
  }

  const catalog = await loadRoleCatalog(selection.organizationId);
  if (!catalog.ok) return <RolesFailure failure={catalog.failure} />;

  return (
    <RolesShell organizationId={selection.organizationId} title="Create a role">
      <div className="max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
        <RoleForm
          action={createRoleAction}
          catalog={catalog.data}
          organizationId={selection.organizationId}
        />
        <div className="mt-5">
          <Link
            className="text-sm text-emerald-300 underline"
            href={roleListHref(selection.organizationId)}
          >
            Cancel
          </Link>
        </div>
      </div>
    </RolesShell>
  );
}
