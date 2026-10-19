import Link from "next/link";
import type { ReactNode } from "react";

import { ActionLink } from "@/components/actions";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { planReadDeniedMessage, validateMembershipPlan, validPlanUuid } from "../contracts";
import { PlanFailure, PlanShell } from "../_components/plan-state";
import { ensurePlanSelection, planWorkspace } from "../workspace";

export const dynamic = "force-dynamic";

export default async function PlanDetailPage({ params, searchParams }: {
  params: Promise<{ planId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const [{ planId }, query] = await Promise.all([params, searchParams]);
  const selection = await ensurePlanSelection(query.organization, `/dashboard/plans/${encodeURIComponent(planId)}`);
  if (selection) return <PlanFailure failure={selection.failure} />;
  if (typeof query.organization !== "string" || !validPlanUuid(query.organization) || !validPlanUuid(planId)) return <PlanFailure failure="validation" />;

  const result = await requestCustomerApi({
    path: `/membership-plans/${planId}`,
    organizationId: query.organization,
    validateResponse: validateMembershipPlan,
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      // The API is authoritative. Fresh context names the real reason for the
      // denial, so the page never claims an outage for a permission decision.
      const workspace = await planWorkspace(query.organization);
      const organization = "organization" in workspace ? workspace.organization : undefined;
      return <PlanFailure failure="forbidden" message={planReadDeniedMessage(organization)} />;
    }
    return <PlanFailure failure={result.failure} />;
  }
  if (result.data.organizationId.toLowerCase() !== result.organizationId || result.data.id.toLowerCase() !== planId.toLowerCase()) {
    return <PlanFailure failure="contract-error" />;
  }
  const plan = result.data;
  const canWrite = result.organization.role === "owner" && result.organization.status === "active";

  return <PlanShell organizationId={result.organizationId} title={plan.name}>
    {result.organization.status !== "active" ? <p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">This organization is read-only. Plans remain visible where your access permits.</p> : null}
    <section className="rounded-2xl border border-slate-800 bg-slate-900 p-5 sm:p-7">
      <dl className="grid gap-5 sm:grid-cols-2">
        <Detail label="Status">{plan.isActive ? "Active" : "Inactive"}</Detail>
        <Detail label="Price">{plan.price} {plan.currency}</Detail>
        <Detail label="Duration">{plan.durationMonths} {plan.durationMonths === 1 ? "month" : "months"}</Detail>
        <Detail label="Description">{plan.description || "No description"}</Detail>
      </dl>
      <div className="mt-6 flex flex-wrap gap-3">
        {canWrite ? <ActionLink emphasis="primary" href={`/dashboard/plans/${encodeURIComponent(plan.id)}/edit?organization=${encodeURIComponent(result.organizationId)}`}>Edit plan</ActionLink> : null}
        <Link className="rounded-lg border border-slate-700 px-4 py-2.5 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" href={`/dashboard/plans?organization=${encodeURIComponent(result.organizationId)}`}>Back to plans</Link>
      </div>
    </section>
  </PlanShell>;
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-xs font-semibold uppercase tracking-wide text-slate-400">{label}</dt><dd className="mt-1 break-words text-sm leading-relaxed text-slate-100">{children}</dd></div>;
}
