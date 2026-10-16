import Link from "next/link";

import { AppScreen } from "@/components/app-screen";
import { ActionLink } from "@/components/actions";
import { APP_EYEBROW } from "@/lib/ui/presentation";
import { createPlanAction } from "../actions";
import { PlanForm } from "../_components/plan-form";
import { PlanFailure, PlanShell } from "../_components/plan-state";
import { planWorkspace, ensurePlanSelection } from "../workspace";

export const dynamic = "force-dynamic";

export default async function NewPlanPage({ searchParams }: { searchParams: Promise<{ organization?: string | string[] }> }) {
  const params = await searchParams;
  const selection = await ensurePlanSelection(params.organization, "/dashboard/plans/new");
  if (selection) return <PlanFailure failure={selection.failure} />;
  const workspace = await planWorkspace(params.organization);
  if ("failure" in workspace) return <PlanFailure failure={workspace.failure} />;
  const organization = workspace.organization;
  if (organization.role !== "owner" || organization.status !== "active") {
    return <AppScreen eyebrow={APP_EYEBROW} title="Plan creation is unavailable" lead={organization.status !== "active" ? "This organization is read-only while it is not active." : "Only an Owner can manage membership plans."} width="wide">
      <ActionLink emphasis="secondary" href={`/dashboard/plans?organization=${encodeURIComponent(organization.id)}`}>Back to plans</ActionLink>
    </AppScreen>;
  }
  return <PlanShell organizationId={organization.id} title="Create membership plan">
    <div className="max-w-2xl rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
      <p className="mb-6 text-sm text-slate-300">Prices are saved exactly as entered. Duration does not calculate membership dates.</p>
      <PlanForm action={createPlanAction} organizationId={organization.id} />
      <div className="mt-5"><Link className="text-sm text-emerald-300 underline" href={`/dashboard/plans?organization=${encodeURIComponent(organization.id)}`}>Cancel</Link></div>
    </div>
  </PlanShell>;
}
