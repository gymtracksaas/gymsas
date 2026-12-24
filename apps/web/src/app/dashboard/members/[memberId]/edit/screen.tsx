import { FormCancelLink, FormDialogBody } from "@/app/dashboard/_components/dashboard-form-dialog";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { UnsavedChangesScope } from "@/components/unsaved-changes";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { updateMemberAction } from "../../actions";
import { MemberForm } from "../../_components/member-form";
import { MemberFailure } from "../../_components/member-state";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../../_components/workspace-refusal";
import { MembersWorkspace } from "../../_components/members-workspace";
import { canEditMemberSite, memberResponseValidator, validUuid, type Member } from "../../contracts";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";


export async function EditMemberScreen({ params, searchParams, inDialog = false }: { inDialog?: boolean;
  params: Promise<{ memberId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const FormWorkspace = inDialog ? FormDialogBody : MembersWorkspace;
  const [{ memberId }, query] = await Promise.all([params, searchParams]);
  const selection = await selectedOrganization(query.organization, `/dashboard/members/${encodeURIComponent(memberId)}/edit`);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string" || !validUuid(memberId)) return <MemberFailure failure="validation" />;

  const request = createCustomerApiRequester();
  const current = await request<Member>({
    path: `/members/${memberId.toLowerCase()}`,
    organizationId: selection.organizationId,
    validateResponse: memberResponseValidator(selection.organizationId, memberId),
  });
  if (!current.ok) {
    if (current.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(selection.organizationId, request, current);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="members" title="Membres indisponibles" inDialog={inDialog} />;
      }
    }
    return <MemberFailure failure={current.failure} />;
  }
  const member = current.data;
  const organization = current.organization;
  // Direct-URL guard with the same capability the API enforces: a permission
  // revoked after the list loaded lands here with a read-only screen, and the
  // update Server Action re-checks again before writing.
  const canEdit = canEditMemberSite(organization, member.siteId);
  const memberHref = `/dashboard/members/${member.id}?organization=${encodeURIComponent(current.organizationId)}`;
  const listHref = `/dashboard/members?organization=${encodeURIComponent(current.organizationId)}`;
  const trail = [{ label: "Membres", href: listHref }, { label: `${member.firstName} ${member.lastName}`, href: memberHref }, { label: "Modifier le membre" }];

  if (!canEdit) return <FormWorkspace organization={organization} workspace={current.workspace} trail={trail}>
    <section aria-labelledby="edit-member-state-heading" className="flex flex-col gap-3">
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-member-state-heading">Membre en lecture seule</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Votre accès actuel à la salle ou au site ne permet pas de modifier ce membre.</p>
    </section>
    <Card className="gap-4 rounded-2xl p-5">
      <ActionLink emphasis="secondary" href={memberHref}>Voir le membre</ActionLink>
    </Card>
  </FormWorkspace>;

  const sites = organization.sites;

  return <FormWorkspace organization={organization} workspace={current.workspace} trail={trail}>
    <section aria-labelledby="edit-member-heading" className="flex flex-col gap-3">
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-member-heading">Modifier le membre</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">La salle et le site ne changent pas. Un champ de contact laissé vide efface la valeur enregistrée.</p>
    </section>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
      <UnsavedChangesScope>
        <MemberForm action={updateMemberAction} organizationId={current.organizationId} sites={sites.map(({ id, name }) => ({ id, name }))} member={member} />
        <div>
          <FormCancelLink className="inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" href={memberHref}>Annuler</FormCancelLink>
        </div>
      </UnsavedChangesScope>
    </Card>
  </FormWorkspace>;
}
