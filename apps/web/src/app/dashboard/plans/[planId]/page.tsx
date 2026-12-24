import Link from "next/link";
import type { ReactNode } from "react";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { formatPrice } from "@/lib/format";
import { canReadPlans, planReadDeniedMessage, validateMembershipPlan, validPlanUuid } from "../contracts";
import { PlanFailure } from "../_components/plan-state";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";

export const dynamic = "force-dynamic";

const BACK_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-4 no-underline text-sm font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export default async function PlanDetailPage({ params, searchParams }: {
  params: Promise<{ planId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const [{ planId }, query] = await Promise.all([params, searchParams]);
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(query.organization, `/dashboard/plans/${encodeURIComponent(planId)}`, request);
  if ("failure" in selection) return <PlanFailure failure={selection.failure} />;
  if (typeof query.organization !== "string" || !validPlanUuid(query.organization) || !validPlanUuid(planId)) return <PlanFailure failure="validation" />;

  const result = await request({
    path: `/membership-plans/${planId}`,
    organizationId: query.organization,
    authorizeOrganization: canReadPlans,
    validateResponse: validateMembershipPlan,
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(query.organization, request, result);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="plans" title="Plans are unavailable" message={planReadDeniedMessage(refused.organization)} />;
      }
    }
    return <PlanFailure failure={result.failure} />;
  }
  if (result.data.organizationId.toLowerCase() !== result.organizationId || result.data.id.toLowerCase() !== planId.toLowerCase()) {
    return <PlanFailure failure="contract-error" />;
  }
  const plan = result.data;
  const canWrite = result.organization.role === "owner" && result.organization.status === "active";
  const plansHref = `/dashboard/plans?organization=${encodeURIComponent(result.organizationId)}`;

  return <WorkspaceShell
    organization={result.organization}
    workspace={result.workspace}
    trail={[{ label: "Plans", href: plansHref }, { label: "Plan details" }]}
  >
    <section aria-labelledby="plan-heading" className="flex flex-col gap-3">
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="plan-heading">{plan.name}</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Price, duration and status for this membership plan.</p>
    </section>

    {result.organization.status !== "active" ? <p className="rounded-lg border border-border bg-muted/40 p-4 text-sm text-foreground">This organization is read-only. Plans remain visible where your access permits.</p> : null}

    <Card className="max-w-3xl gap-5 rounded-2xl p-5 sm:p-7">
      <dl className="grid gap-4 sm:grid-cols-2">
        <Detail label="Status">{plan.isActive ? "Active" : "Inactive"}</Detail>
        <Detail label="Price">{formatPrice(plan.price, plan.currency)}</Detail>
        <Detail label="Duration">{plan.durationMonths} {plan.durationMonths === 1 ? "month" : "months"}</Detail>
        <Detail label="Description">{plan.description || "No description"}</Detail>
      </dl>
      <div className="flex flex-wrap gap-3">
        {canWrite ? <ActionLink emphasis="primary" href={`/dashboard/plans/${encodeURIComponent(plan.id)}/edit?organization=${encodeURIComponent(result.organizationId)}`} scroll={false}>Edit plan</ActionLink> : null}
        <Link className={BACK_LINK_CLASS} href={plansHref} prefetch={false}>Back to plans</Link>
      </div>
    </Card>
  </WorkspaceShell>;
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">{label}</dt><dd className="mt-1 break-words text-sm leading-relaxed text-foreground">{children}</dd></div>;
}
