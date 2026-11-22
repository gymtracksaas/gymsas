import { FormCancelLink, FormDialogBody } from "@/app/dashboard/_components/dashboard-form-dialog";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { createPlanAction } from "../actions";
import { PlanForm } from "../_components/plan-form";
import { PlanFailure } from "../_components/plan-state";
import { planWorkspace, ensurePlanSelection } from "../workspace";
import { WorkspaceShell } from "../../_components/workspace-shell";


const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export async function NewPlanScreen({ searchParams, inDialog = false }: { inDialog?: boolean; searchParams: Promise<{ organization?: string | string[] }> }) {
  const FormWorkspace = inDialog ? FormDialogBody : WorkspaceShell;
  const params = await searchParams;
  const selection = await ensurePlanSelection(params.organization, "/dashboard/plans/new");
  if (selection) return <PlanFailure failure={selection.failure} />;
  const workspace = await planWorkspace(params.organization);
  if ("failure" in workspace) return <PlanFailure failure={workspace.failure} />;
  const organization = workspace.organization;
  const plansHref = `/dashboard/plans?organization=${encodeURIComponent(organization.id)}`;
  const trail = [{ label: "Plans", href: plansHref }, { label: "Add plan" }];
  // Owner-only write surface: the capability is decided from fresh context
  // before any form is rendered, and the create Server Action re-checks the
  // live Owner role before writing.
  if (organization.role !== "owner" || organization.status !== "active") {
    return <FormWorkspace organization={organization} trail={trail}>
      <section aria-labelledby="plan-creation-state-heading" className="flex flex-col gap-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">{DASHBOARD_EYEBROW}</p>
        <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="plan-creation-state-heading">Plan creation is unavailable</h1>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">{organization.status !== "active" ? "This organization is read-only while it is not active." : "Only an Owner can manage membership plans."}</p>
      </section>
      <Card className="gap-4 rounded-2xl p-5">
        <ActionLink emphasis="secondary" href={plansHref}>Back to plans</ActionLink>
      </Card>
    </FormWorkspace>;
  }
  return <FormWorkspace organization={organization} trail={trail}>
    <section aria-labelledby="add-plan-heading" className="flex flex-col gap-3">
      <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">{DASHBOARD_EYEBROW}</p>
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="add-plan-heading">Add plan</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Prices are saved to two decimal places without rounding. Duration does not calculate membership dates.</p>
    </section>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
      <PlanForm action={createPlanAction} organizationId={organization.id} />
      <div>
        <FormCancelLink className={LINK_CLASS} href={plansHref}>Cancel</FormCancelLink>
      </div>
    </Card>
  </FormWorkspace>;
}
