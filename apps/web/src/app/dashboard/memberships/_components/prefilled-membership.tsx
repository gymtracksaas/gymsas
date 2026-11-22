import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import { FormCancelLink, FormDialogBody } from "../../_components/dashboard-form-dialog";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { createMembershipAction } from "../actions";
import { loadPrefilledCreation } from "../prefilled-creation";
import { memberChoiceLabel, workspaceHref } from "../navigation";
import { MembershipFailure } from "./membership-state";
import { MembershipForm } from "./membership-form";
import { membershipRefusalMessage } from "../workspace";

const FIELD =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-sm";
const WORKSPACE_LINK =
  "inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export async function PrefilledMembership(props: { organizationId: string; memberId: string; siteId: string; planQ: string; inDialog?: boolean }) {
  const result = await loadPrefilledCreation(createCustomerApiRequester(), props);
  if (!result.ok) return <MembershipFailure failure={result.failure} message={await membershipRefusalMessage(result.failure, props.organizationId, "create")} />;
  const { member, organization, plans } = result;
  const selectedMember = { id: member.id, name: memberChoiceLabel(member, organization.sites) };
  const FormWorkspace = props.inDialog ? FormDialogBody : WorkspaceShell;
  return <FormWorkspace
    organization={organization}
    trail={[{ label: "Memberships", href: workspaceHref("/dashboard/memberships", props.organizationId) }, { label: "Create membership" }]}
  >
    <section aria-labelledby="create-membership-heading" className="flex flex-col gap-3">
      <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">{DASHBOARD_EYEBROW}</p>
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="create-membership-heading">Create membership</h1>
    </section>
    <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 sm:p-6">
      <p className="text-[15px] leading-relaxed text-foreground">Create a membership for {member.firstName} {member.lastName}.</p>
      <LiveFilterForm refreshCurrentPage={!props.inDialog} className="flex flex-wrap items-end gap-3">
        <input name="organization" type="hidden" value={props.organizationId} />
        <input name="memberId" type="hidden" value={member.id} />
        <label className="flex w-full flex-col gap-1.5 text-sm font-medium text-foreground sm:w-72" htmlFor="prefilled-planQ">Find plan
          <input className={FIELD} defaultValue={props.planQ} id="prefilled-planQ" maxLength={100} name="planQ" />
        </label>
      </LiveFilterForm>
      {plans.length ? <MembershipForm action={createMembershipAction} organizationId={props.organizationId} siteId={member.siteId}
        sites={organization.sites} selectedMember={selectedMember} plans={plans} /> : <p className="text-sm text-muted-foreground">No matching active plans. Try another search or create an active plan.</p>}
      {result.hasMore ? <p className="text-sm text-muted-foreground">More than 100 plans match. Refine the search to find another plan.</p> : null}
    </section>
    <div>
      <FormCancelLink className={WORKSPACE_LINK} href={workspaceHref(`/dashboard/members/${member.id}`, props.organizationId)}>Back to member</FormCancelLink>
    </div>
  </FormWorkspace>;
}
