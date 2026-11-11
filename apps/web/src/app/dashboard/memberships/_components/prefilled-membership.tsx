import Link from "next/link";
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
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground focus:border-emerald-300 focus:outline-none focus-visible:ring-3 focus-visible:ring-emerald-300/50 sm:text-sm";
const PRIMARY_BUTTON =
  "inline-flex min-h-11 w-full items-center justify-center rounded-lg bg-emerald-500 px-4 font-semibold text-slate-950 transition-colors hover:bg-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none sm:w-auto";
const WORKSPACE_LINK =
  "inline-flex min-h-11 items-center text-sm font-semibold text-emerald-300 transition-colors hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export async function PrefilledMembership(props: { organizationId: string; memberId: string; siteId: string; planQ: string }) {
  const result = await loadPrefilledCreation(createCustomerApiRequester(), props);
  if (!result.ok) return <MembershipFailure failure={result.failure} message={await membershipRefusalMessage(result.failure, props.organizationId, "create")} />;
  const { member, organization, plans } = result;
  const selectedMember = { id: member.id, name: memberChoiceLabel(member, organization.sites) };
  return <WorkspaceShell
    activeKey="memberships"
    organization={organization}
    trail={[{ label: "Memberships", href: workspaceHref("/dashboard/memberships", props.organizationId) }, { label: "Create membership" }]}
  >
    <section aria-labelledby="create-membership-heading" className="flex flex-col gap-3">
      <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">{DASHBOARD_EYEBROW}</p>
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="create-membership-heading">Create membership</h1>
    </section>
    <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 sm:p-6">
      <p className="text-[15px] leading-relaxed text-foreground">Create a membership for {member.firstName} {member.lastName}.</p>
      <form className="flex flex-wrap items-end gap-3" method="GET">
        <input name="organization" type="hidden" value={props.organizationId} />
        <input name="memberId" type="hidden" value={member.id} />
        <label className="flex w-full flex-col gap-1.5 text-sm font-medium text-foreground sm:w-72" htmlFor="planQ">Find plan
          <input className={FIELD} defaultValue={props.planQ} id="planQ" maxLength={100} name="planQ" />
        </label>
        <button className={PRIMARY_BUTTON} type="submit">Find plan</button>
      </form>
      {plans.length ? <MembershipForm action={createMembershipAction} organizationId={props.organizationId} siteId={member.siteId}
        sites={organization.sites} selectedMember={selectedMember} plans={plans} /> : <p className="text-sm text-muted-foreground">No matching active plans. Try another search or create an active plan.</p>}
      {result.hasMore ? <p className="text-sm text-muted-foreground">More than 100 plans match. Refine the search to find another plan.</p> : null}
    </section>
    <div>
      <Link className={WORKSPACE_LINK} href={workspaceHref(`/dashboard/members/${member.id}`, props.organizationId)}>Back to member</Link>
    </div>
  </WorkspaceShell>;
}
