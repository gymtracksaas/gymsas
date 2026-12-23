import { createCustomerApiRequester } from "@/lib/api/customer-api";
import type { SelectedWorkspace } from "@/lib/api/me-context";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import { FormCancelLink, FormDialogBody } from "@/app/dashboard/_components/dashboard-form-dialog";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { UnsavedChangesScope } from "@/components/unsaved-changes";
import { createPlanAction } from "../actions";
import { PlanForm } from "../_components/plan-form";
import { PlanFailure } from "../_components/plan-state";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { validPlanUuid } from "../contracts";
import { WorkspaceShell } from "../../_components/workspace-shell";


export async function NewPlanScreen({ searchParams, inDialog = false }: { inDialog?: boolean; searchParams: Promise<{ organization?: string | string[] }> }) {
  const FormWorkspace = inDialog ? FormDialogBody : WorkspaceShell;
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, "/dashboard/plans/new", request);
  if ("failure" in selection) return <PlanFailure failure={selection.failure} />;
  if (typeof params.organization !== "string" || !validPlanUuid(params.organization)) return <PlanFailure failure="validation" />;
  const orgId = params.organization.toLowerCase();
  const context = await request.getContext();
  if (!context.ok) return <PlanFailure failure={context.reason === "unauthenticated" ? "unauthenticated" : context.reason === "forbidden" ? "forbidden" : "unavailable"} />;
  const organization = context.context.organizations.find((item) => item.id.toLowerCase() === orgId);
  if (!organization) return <PlanFailure failure="forbidden" />;
  const workspace: SelectedWorkspace = {
    user: context.context.user,
    organization,
    organizationCount: context.context.organizations.length,
    platformAdmin: context.context.platformAdmin,
  };
  const plansHref = `/dashboard/plans?organization=${encodeURIComponent(organization.id)}`;
  const trail = [{ label: "Plans", href: plansHref }, { label: "Add plan" }];
  // Owner-only write surface: the capability is decided from fresh context
  // before any form is rendered, and the create Server Action re-checks the
  // live Owner role before writing.
  if (organization.role !== "owner" || organization.status !== "active") {
    return <FormWorkspace organization={organization} workspace={workspace} trail={trail}>
      <section aria-labelledby="plan-creation-state-heading" className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="plan-creation-state-heading">Plan creation is unavailable</h1>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">{organization.status !== "active" ? "This organization is read-only while it is not active." : "Only an Owner can manage membership plans."}</p>
      </section>
      <Card className="gap-4 rounded-2xl p-5">
        <ActionLink emphasis="secondary" href={plansHref}>Back to plans</ActionLink>
      </Card>
    </FormWorkspace>;
  }
  return <FormWorkspace organization={organization} workspace={workspace} trail={trail}>
    <section aria-labelledby="add-plan-heading" className="flex flex-col gap-3">
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="add-plan-heading">Add plan</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Prices are saved to two decimal places without rounding. Duration does not calculate membership dates.</p>
    </section>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
      <UnsavedChangesScope>
        <PlanForm action={createPlanAction} organizationId={organization.id} />
        <div>
          <FormCancelLink className={workspaceLinkClass} href={plansHref}>Cancel</FormCancelLink>
        </div>
      </UnsavedChangesScope>
    </Card>
  </FormWorkspace>;
}
