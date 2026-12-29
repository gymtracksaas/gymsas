import { workspaceLinkClass } from "@/components/ui/link-styles";
import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import { UnsavedChangesScope } from "@/components/unsaved-changes";
import { FormCancelLink, FormDialogBody } from "../../_components/dashboard-form-dialog";
import type { CustomerApiRequester } from "@/lib/api/customer-api";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";
import { createMembershipAction } from "../actions";
import { loadPrefilledCreation } from "../prefilled-creation";
import { memberChoiceLabel } from "../navigation";
import { memberFullName } from "../../members/contracts";
import { workspaceHref } from "../../_lib/workspace-href";
import { MembershipFailure } from "./membership-state";
import { MembershipForm } from "./membership-form";
import { canRecordMembershipWithCollect, membershipFailureMessage } from "../contracts";
import { membershipDebtNotice } from "../../_lib/membership-payment";
import { checkoutCapabilities } from "../../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../../deadlines/checkout-workspace";

const FIELD =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-sm";
export async function PrefilledMembership(props: { organizationId: string; memberId: string; siteId: string; planQ: string; request: CustomerApiRequester; inDialog?: boolean }) {
  const result = await loadPrefilledCreation(props.request, props);
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(props.organizationId, props.request);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="memberships" title="Abonnements indisponibles" message={membershipFailureMessage("forbidden", { organization: refused.organization, capability: "create" })} inDialog={props.inDialog} />;
      }
    }
    return <MembershipFailure failure={result.failure} />;
  }
  const { member, organization, workspace, plans } = result;
  const selectedMember = { id: member.id, name: memberChoiceLabel(member, organization.sites) };
  const debtNotice = membershipDebtNotice(member.membershipSummary);
  const FormWorkspace = props.inDialog ? FormDialogBody : WorkspaceShell;
  return <FormWorkspace
    organization={organization}
    workspace={workspace}
  >
    <section aria-labelledby="create-membership-heading" className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold tracking-tight break-words sm:text-3xl" id="create-membership-heading">Créer un abonnement</h1>
    </section>
    <UnsavedChangesScope>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization)}>
      <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 sm:p-6">
        <p className="text-[15px] leading-relaxed text-foreground">Créez un abonnement pour {memberFullName(member)}.</p>
        <LiveFilterForm refreshCurrentPage={!props.inDialog} className="flex flex-wrap items-end gap-3">
          <input name="organization" type="hidden" value={props.organizationId} />
          <input name="memberId" type="hidden" value={member.id} />
          <label className="flex w-full flex-col gap-1.5 text-sm font-medium text-foreground sm:w-72" htmlFor="prefilled-planQ">Rechercher une formule
            <input className={FIELD} defaultValue={props.planQ} id="prefilled-planQ" maxLength={100} name="planQ" />
          </label>
        </LiveFilterForm>
        {plans.length ? <MembershipForm action={createMembershipAction} canCollect={canRecordMembershipWithCollect(organization)} cashPinRequired={organization.cashPinRequired} debtNotice={debtNotice} organizationId={props.organizationId} siteId={member.siteId}
          sites={organization.sites} selectedMember={selectedMember} plans={plans} /> : <p className="text-sm text-muted-foreground">Aucune formule active ne correspond. Essayez une autre recherche ou créez une formule active.</p>}
        {result.hasMore ? <p className="text-sm text-muted-foreground">Plus de 100 formules correspondent. Précisez la recherche pour en trouver une autre.</p> : null}
      </section>
      </CheckoutWorkspace>
      <div>
        <FormCancelLink fullPage className={workspaceLinkClass} href={workspaceHref(`/dashboard/members/${member.id}`, props.organizationId)}>Retour au membre</FormCancelLink>
      </div>
    </UnsavedChangesScope>
  </FormWorkspace>;
}
