import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { FormCancelLink, FormDialogBody } from "@/app/dashboard/_components/dashboard-form-dialog";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { createRoleAction } from "../actions";
import { RoleForm } from "../_components/role-form";
import { RolesFailure } from "../_components/role-state";
import { canCreateRole, roleListHref } from "../contracts";
import { loadRoleCatalog, selectedRolesOrganization } from "../workspace";


const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export async function NewRoleScreen({
  searchParams,
  inDialog = false,
}: {
  inDialog?: boolean;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const FormWorkspace = inDialog ? FormDialogBody : WorkspaceShell;
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedRolesOrganization(
    params.organization,
    "/dashboard/roles/new",
    request,
  );
  if ("failure" in selection) return <RolesFailure failure={selection.failure} />;

  const rolesHref = roleListHref(selection.organizationId);
  const trail = [{ label: "Roles", href: rolesHref }, { label: "Create role" }];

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
      <FormWorkspace
        organization={selection.organization}
        trail={trail}
      >
        <section
          aria-labelledby="role-creation-state-heading"
          className="flex flex-col gap-3"
        >
          <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
            {DASHBOARD_EYEBROW}
          </p>
          <h1
            className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
            id="role-creation-state-heading"
          >
            Role creation is unavailable
          </h1>
          <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
            {lead}
          </p>
        </section>
        <Card className="gap-4 rounded-2xl p-5">
          <div>
            <ActionLink emphasis="secondary" href={rolesHref}>
              Back to Roles
            </ActionLink>
          </div>
        </Card>
      </FormWorkspace>
    );
  }

  const catalog = await loadRoleCatalog(selection.organizationId, request);
  if (!catalog.ok) return <RolesFailure failure={catalog.failure} />;

  return (
    <FormWorkspace
      organization={selection.organization}
      trail={trail}
    >
      <section aria-labelledby="create-role-heading" className="flex flex-col gap-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">
          {DASHBOARD_EYEBROW}
        </p>
        <h1
          className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
          id="create-role-heading"
        >
          Create a role
        </h1>
      </section>
      <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
        <RoleForm
          action={createRoleAction}
          catalog={catalog.data}
          organizationId={selection.organizationId}
        />
        <div>
          <FormCancelLink className={LINK_CLASS} href={rolesHref}>
            Cancel
          </FormCancelLink>
        </div>
      </Card>
    </FormWorkspace>
  );
}
