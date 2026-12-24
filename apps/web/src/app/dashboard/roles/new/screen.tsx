import { workspaceLinkClass } from "@/components/ui/link-styles";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { FormCancelLink, FormDialogBody } from "@/app/dashboard/_components/dashboard-form-dialog";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { UnsavedChangesScope } from "@/components/unsaved-changes";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { createRoleAction } from "../actions";
import { RoleForm } from "../_components/role-form";
import { RolesFailure } from "../_components/role-state";
import { canCreateRole, roleListHref } from "../contracts";
import { selectedOwnerRead } from "@/app/dashboard/_lib/selected-organization";
import { loadRoleCatalog } from "../role-catalog";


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
  const selection = await selectedOwnerRead(
    params.organization,
    "/dashboard/roles/new",
    request,
    (organizationId) => loadRoleCatalog(organizationId, request),
  );
  if ("failure" in selection) {
    if (selection.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(params.organization, request, selection);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="roles" title="Rôles indisponibles" inDialog={inDialog} />;
      }
    }
    return <RolesFailure failure={selection.failure} />;
  }

  const rolesHref = roleListHref(selection.organizationId);
  const trail = [{ label: "Rôles", href: rolesHref }, { label: "Créer un rôle" }];

  // Direct-URL guard: the form is only offered to an active Owner. The Server
  // Action re-checks the fresh context and the API re-resolves the live Owner
  // membership, so a permission or membership that was withdrawn after this
  // page rendered still fails truthfully on submit.
  if (!canCreateRole(selection.organization)) {
    const lead =
      selection.organization.status !== "active"
        ? "Cette salle est en lecture seule tant qu’elle n’est pas active : aucun rôle ne peut être créé."
        : "Seul un propriétaire peut créer des rôles.";
    return (
      <FormWorkspace
        organization={selection.organization}
        workspace={selection.result.workspace}
        trail={trail}
      >
        <section
          aria-labelledby="role-creation-state-heading"
          className="flex flex-col gap-3"
        >
          <h1
            className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
            id="role-creation-state-heading"
          >
            Création de rôle indisponible
          </h1>
          <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
            {lead}
          </p>
        </section>
        <Card className="gap-4 rounded-2xl p-5">
          <div>
            <ActionLink emphasis="secondary" href={rolesHref}>
              Retour aux rôles
            </ActionLink>
          </div>
        </Card>
      </FormWorkspace>
    );
  }

  const catalog = selection.result;

  return (
    <FormWorkspace
      organization={selection.organization}
      workspace={catalog.workspace}
      trail={trail}
    >
      <section aria-labelledby="create-role-heading" className="flex flex-col gap-3">
        <h1
          className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
          id="create-role-heading"
        >
          Créer un rôle
        </h1>
      </section>
      <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
        <UnsavedChangesScope>
          <RoleForm
            action={createRoleAction}
            catalog={catalog.data}
            organizationId={selection.organizationId}
          />
          <div>
            <FormCancelLink className={workspaceLinkClass} href={rolesHref}>
              Annuler
            </FormCancelLink>
          </div>
        </UnsavedChangesScope>
      </Card>
    </FormWorkspace>
  );
}
