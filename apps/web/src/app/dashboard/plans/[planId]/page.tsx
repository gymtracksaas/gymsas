
import { ActionLink } from "@/components/actions";
import { PageHeader } from "@/components/page-header";
import { StatusPill } from "@/components/status";
import { Detail, DetailCard, DetailList, ReadOnlyNotice } from "../../_components/record-ui";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { formatPrice } from "@/lib/format";
import { canReadPlans, planReadDeniedMessage, validateMembershipPlan, validPlanUuid } from "../contracts";
import { PlanFailure } from "../_components/plan-state";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../_components/workspace-refusal";

export const dynamic = "force-dynamic";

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
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="plans" title="Formules indisponibles" message={planReadDeniedMessage(refused.organization)} />;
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
  >
    <PageHeader
      actions={canWrite ? <ActionLink emphasis="primary" href={`/dashboard/plans/${encodeURIComponent(plan.id)}/edit?organization=${encodeURIComponent(result.organizationId)}`} scroll={false}>Modifier la formule</ActionLink> : null}
      back={{ href: plansHref, label: "Retour aux formules" }}
      headingId="plan-heading"
      title={plan.name}
    />

    {result.organization.status !== "active" ? <ReadOnlyNotice>Cette salle est en lecture seule. Les formules restent visibles selon votre accès.</ReadOnlyNotice> : null}

    <DetailCard className="max-w-3xl">
      <DetailList>
        <Detail label="Prix">{formatPrice(plan.price, plan.currency)}</Detail>
        <Detail label="Durée">{plan.durationMonths} mois</Detail>
        <Detail label="Statut"><StatusPill label={plan.isActive ? "Active" : "Inactive"} tone={plan.isActive ? "positive" : "neutral"} /></Detail>
        <Detail label="Description">{plan.description || "Sans description"}</Detail>
      </DetailList>
    </DetailCard>
  </WorkspaceShell>;
}
