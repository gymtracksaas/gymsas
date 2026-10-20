import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { updatePlanAction } from "../../actions";
import { validateMembershipPlan, validPlanUuid } from "../../contracts";
import { PlanForm } from "../../_components/plan-form";
import { PlanFailure, PlanShell } from "../../_components/plan-state";
import { ensurePlanSelection, planWorkspace } from "../../workspace";

export const dynamic = "force-dynamic";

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
  if (organization.role !== "owner") return <AppScreen eyebrow={APP_EYEBROW} title="Plan editing is unavailable" lead="Only an Owner can manage membership plans." width="wide">
    <ActionLink emphasis="secondary" href={`/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(organization.id)}`}>Back to plan</ActionLink>
  </AppScreen>;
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

  return <PlanShell organizationId={result.organizationId} title="Edit membership plan">
    <div className="max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
      <p className="mb-6 text-sm text-slate-300">Changes apply to the plan record. Existing memberships keep their recorded dates.</p>
      <PlanForm action={updatePlanAction} organizationId={result.organizationId} plan={result.data} />
      <div className="mt-5"><Link className="text-sm text-emerald-300 underline" href={`/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(result.organizationId)}`}>Cancel</Link></div>
    </div>
  </PlanShell>;
}
