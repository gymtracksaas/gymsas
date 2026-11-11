import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceShell } from "../../../_components/workspace-shell";
import { updatePlanAction } from "../../actions";
import { validateMembershipPlan, validPlanUuid } from "../../contracts";
import { PlanForm } from "../../_components/plan-form";
import { PlanFailure } from "../../_components/plan-state";
import { ensurePlanSelection, planWorkspace } from "../../workspace";

export const dynamic = "force-dynamic";

const WORKSPACE_LINK =
  "inline-flex min-h-11 items-center text-sm font-semibold text-emerald-300 transition-colors hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

function planTrail(organizationId: string, planId: string) {
  return [
    { label: "Plans", href: `/dashboard/plans?organization=${encodeURIComponent(organizationId)}` },
    { label: "Plan details", href: `/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(organizationId)}` },
    { label: "Edit plan" },
  ];
}

export default async function EditPlanPage({ params, searchParams }: {
  params: Promise<{ planId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const [{ planId }, query] = await Promise.all([params, searchParams]);
  const currentPath = `/dashboard/plans/${encodeURIComponent(planId)}/edit`;
  const selection = await ensurePlanSelection(query.organization, currentPath);
  if (selection) return <PlanFailure failure={selection.failure} />;
  if (typeof query.organization !== "string" || !validPlanUuid(query.organization) || !validPlanUuid(planId)) return <PlanFailure failure="validation" />;

  // Plan editing is an Owner-only write surface. Resolve the organization from
  // fresh context BEFORE the Plan read, so a non-Owner is told the truth
  // ("only an Owner can manage plans") instead of a Plan-read denial, and is
  // never handed the edit form. The API enforces the same rule again.
  const workspace = await planWorkspace(query.organization);
  if ("failure" in workspace) return <PlanFailure failure={workspace.failure} />;
  const organization = workspace.organization;
  if (organization.role !== "owner") return <WorkspaceShell activeKey="plans" organization={organization} trail={planTrail(organization.id, planId)}>
    <section aria-labelledby="edit-plan-state-heading" className="flex flex-col gap-3">
      <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">{DASHBOARD_EYEBROW}</p>
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-plan-state-heading">Plan editing is unavailable</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Only an Owner can manage membership plans.</p>
    </section>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5">
      <ActionLink emphasis="secondary" href={`/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(organization.id)}`}>Back to plan</ActionLink>
    </Card>
  </WorkspaceShell>;
  if (organization.status !== "active") redirect(`/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(organization.id)}`);

  const result = await requestCustomerApi({
    path: `/membership-plans/${planId}`,
    organizationId: query.organization,
    validateResponse: validateMembershipPlan,
  });
  if (!result.ok) return <PlanFailure failure={result.failure} />;
  if (result.data.organizationId.toLowerCase() !== result.organizationId || result.data.id.toLowerCase() !== planId.toLowerCase()) {
    return <PlanFailure failure="contract-error" />;
  }

  return <WorkspaceShell activeKey="plans" organization={result.organization} trail={planTrail(result.organizationId, planId)}>
    <section aria-labelledby="edit-plan-heading" className="flex flex-col gap-3">
      <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">{DASHBOARD_EYEBROW}</p>
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-plan-heading">Edit membership plan</h1>
    </section>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
      <p className="text-sm leading-relaxed text-muted-foreground">Changes apply to the plan record. Existing memberships keep their recorded dates.</p>
      <PlanForm action={updatePlanAction} organizationId={result.organizationId} plan={result.data} />
      <div><Link className={WORKSPACE_LINK} href={`/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(result.organizationId)}`}>Cancel</Link></div>
    </Card>
  </WorkspaceShell>;
}
