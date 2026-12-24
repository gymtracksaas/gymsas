import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import { FormCancelLink, FormDialogBody } from "@/app/dashboard/_components/dashboard-form-dialog";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { UnsavedChangesScope } from "@/components/unsaved-changes";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { WorkspaceShell } from "../../../_components/workspace-shell";
import { updatePlanAction } from "../../actions";
import { validateMembershipPlan, validPlanUuid } from "../../contracts";
import { PlanForm } from "../../_components/plan-form";
import { PlanFailure } from "../../_components/plan-state";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";


function planTrail(organizationId: string, planId: string) {
  return [
    { label: "Formules", href: `/dashboard/plans?organization=${encodeURIComponent(organizationId)}` },
    { label: "Détails de la formule", href: `/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(organizationId)}` },
    { label: "Modifier la formule" },
  ];
}

export async function EditPlanScreen({ params, searchParams, inDialog = false }: { inDialog?: boolean;
  params: Promise<{ planId: string }>;
  searchParams: Promise<{ organization?: string | string[] }>;
}) {
  const FormWorkspace = inDialog ? FormDialogBody : WorkspaceShell;
  const [{ planId }, query] = await Promise.all([params, searchParams]);
  const currentPath = `/dashboard/plans/${encodeURIComponent(planId)}/edit`;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(query.organization, currentPath, request);
  if ("failure" in selection) return <PlanFailure failure={selection.failure} />;
  if (typeof query.organization !== "string" || !validPlanUuid(query.organization) || !validPlanUuid(planId)) return <PlanFailure failure="validation" />;

  const orgId = query.organization.toLowerCase();
  const result = await request({
    path: `/membership-plans/${planId}`,
    organizationId: query.organization,
    validateResponse: validateMembershipPlan,
  });
  let organization: MeContextOrganization;
  let workspace: SelectedWorkspace | undefined;
  if (result.ok) {
    organization = result.organization;
    workspace = result.workspace;
  }
  else {
    if (result.failure !== "forbidden") return <PlanFailure failure={result.failure} />;
    const context = await request.getContext();
    if (!context.ok) return <PlanFailure failure={context.reason === "unauthenticated" ? "unauthenticated" : context.reason === "forbidden" ? "forbidden" : "unavailable"} />;
    const found = context.context.organizations.find((item) => item.id.toLowerCase() === orgId);
    if (!found) return <PlanFailure failure="forbidden" />;
    organization = found;
    workspace = {
      user: context.context.user,
      organization: found,
      organizationCount: context.context.organizations.length,
      platformAdmin: context.context.platformAdmin,
    };
    if (organization.role === "owner") return <PlanFailure failure="forbidden" />;
  }
  if (organization.role !== "owner") return <FormWorkspace organization={organization} workspace={workspace} trail={planTrail(organization.id, planId)}>
    <section aria-labelledby="edit-plan-state-heading" className="flex flex-col gap-3">
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-plan-state-heading">Modification de la formule indisponible</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Seul un propriétaire peut gérer les formules.</p>
    </section>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5">
      <ActionLink emphasis="secondary" href={`/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(organization.id)}`}>Retour à la formule</ActionLink>
    </Card>
  </FormWorkspace>;
  if (organization.status !== "active") redirect(`/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(organization.id)}`);
  if (!result.ok) return <PlanFailure failure={result.failure} />;
  if (result.data.organizationId.toLowerCase() !== result.organizationId || result.data.id.toLowerCase() !== planId.toLowerCase()) {
    return <PlanFailure failure="contract-error" />;
  }

  return <FormWorkspace organization={result.organization} workspace={result.workspace} trail={planTrail(result.organizationId, planId)}>
    <section aria-labelledby="edit-plan-heading" className="flex flex-col gap-3">
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-plan-heading">Modifier la formule</h1>
    </section>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
      <p className="text-sm leading-relaxed text-muted-foreground">Les modifications s’appliquent à la formule. Les abonnements existants gardent leurs dates enregistrées.</p>
      <UnsavedChangesScope>
        <PlanForm action={updatePlanAction} organizationId={result.organizationId} plan={result.data} />
        <div><FormCancelLink className={workspaceLinkClass} href={`/dashboard/plans/${encodeURIComponent(planId)}?organization=${encodeURIComponent(result.organizationId)}`}>Annuler</FormCancelLink></div>
      </UnsavedChangesScope>
    </Card>
  </FormWorkspace>;
}
