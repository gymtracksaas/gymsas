import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import { FormCancelLink, FormDialogBody } from "@/app/dashboard/_components/dashboard-form-dialog";

import { ActionLink } from "@/components/actions";
import { Card } from "@/components/ui/card";
import { UnsavedChangesScope } from "@/components/unsaved-changes";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { WorkspaceShell } from "../../../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../../../_components/workspace-refusal";
import { MembershipFailure } from "../../_components/membership-state";
import { MembershipForm } from "../../_components/membership-form";
import { updateMembershipAction } from "../../actions";
import { canChangeMembershipPlan, canUpdateMembershipAtSite, membershipFailureMessage, membershipPlanOptions, validatePlan, validatePlanPage, validUuid, type Page, type Plan } from "../../contracts";
import { validateMembershipRead } from "../../validity";
import { MembershipValidityView } from "../../_components/membership-validity";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { searchText } from "../../navigation";

const LIMIT = 100;

export async function EditMembershipScreen({ params, searchParams, inDialog = false }: { inDialog?: boolean; params: Promise<{ membershipId: string }>; searchParams: Promise<{ organization?: string | string[]; planQ?: string | string[] }> }) {
  const FormWorkspace = inDialog ? FormDialogBody : WorkspaceShell;
  const [{ membershipId }, query] = await Promise.all([params, searchParams]);
  const request = createCustomerApiRequester();
  const selected = await selectedOrganization(query.organization, `/dashboard/memberships/${encodeURIComponent(membershipId)}/edit`, request);
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  let planQ: string;
  try { planQ = searchText(query.planQ); }
  catch { return <MembershipFailure failure="validation" />; }
  if (typeof organizationId !== "string" || !validUuid(organizationId) || !validUuid(membershipId)) return <MembershipFailure failure="validation" />;

  const membershipResult = await request({ path: `/memberships/${membershipId}`, organizationId, validateResponse: validateMembershipRead });
  if (!membershipResult.ok) {
    if (membershipResult.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(organizationId, request, membershipResult);
      if (refused) {
        return <WorkspaceRefusal organization={refused.organization} workspace={refused.workspace} page="memberships" title="Abonnements indisponibles" message={membershipFailureMessage("forbidden", { organization: refused.organization, capability: "update" })} inDialog={inDialog} />;
      }
    }
    return <MembershipFailure failure={membershipResult.failure} code={membershipResult.code} />;
  }
  if (membershipResult.data.id.toLowerCase() !== membershipId.toLowerCase()) return <MembershipFailure failure="contract-error" />;
  const membership = membershipResult.data;
  const membershipsHref = `/dashboard/memberships?organization=${encodeURIComponent(membershipResult.organizationId)}`;
  const membershipHref = `/dashboard/memberships/${encodeURIComponent(membership.id)}?organization=${encodeURIComponent(membershipResult.organizationId)}`;
  const trail = [
    { label: "Abonnements", href: membershipsHref },
    { label: "Détails de l’abonnement", href: membershipHref },
    { label: "Modifier l’abonnement" },
  ];
  // The write capability is checked before the dependent plan choices are
  // fetched: a permission revoked after the list loaded lands here with a
  // read-only screen instead of a plan request the API would deny anyway, and
  // the update Server Action re-checks the live context again before writing.
  if (!canUpdateMembershipAtSite(membershipResult.organization, membership.siteId)) {
    return <FormWorkspace organization={membershipResult.organization} workspace={membershipResult.workspace} trail={trail}>
      <section aria-labelledby="edit-membership-state-heading" className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-membership-state-heading">Modifier l’abonnement</h1>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Les abonnements de cette salle ou de ce site sont en lecture seule.</p>
      </section>
      <Card className="max-w-2xl gap-4 rounded-2xl p-5">
        <ActionLink emphasis="secondary" href={membershipHref}>Voir l’abonnement</ActionLink>
      </Card>
    </FormWorkspace>;
  }
  const plansQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", isActive: "true" });
  if (planQ) plansQuery.set("q", planQ);
  // The plan of an existing membership is fixed for a role that may not change
  // it: the API refuses a plan correction for such a caller, so the form
  // offers no plan choice and the page needs no plan list. The recorded plan is
  // read for its label only, and a role that may not read plans simply has no
  // label — it is never told it has no access to the organization.
  const agreementLocked = !canChangeMembershipPlan(membershipResult.organization);
  const currentPlanRequest = request({ path: `/membership-plans/${membership.planId}`, organizationId: membershipResult.organizationId, validateResponse: validatePlan });
  let plans: Plan[];
  let morePlans = false;
  if (agreementLocked) {
    const currentPlan = await currentPlanRequest;
    if (currentPlan.ok) {
      if (currentPlan.data.id.toLowerCase() !== membership.planId.toLowerCase() || currentPlan.data.organizationId.toLowerCase() !== membershipResult.organizationId) return <MembershipFailure failure="contract-error" />;
      plans = [currentPlan.data];
    } else {
      if (currentPlan.failure !== "forbidden") return <MembershipFailure failure={currentPlan.failure} />;
      plans = [];
    }
  } else {
    const [plansResult, currentPlan] = await Promise.all([
      request<Page<Plan>>({ path: `/membership-plans?${plansQuery}`, organizationId: membershipResult.organizationId, validateResponse: (value) => validatePlanPage(value, { limit: LIMIT, offset: 0 }) }),
      currentPlanRequest,
    ]);
    if (!plansResult.ok) return <MembershipFailure failure={plansResult.failure} />;
    morePlans = plansResult.data.hasMore;
    plans = plansResult.data.items;
    if (!plans.some((plan) => plan.id.toLowerCase() === membership.planId.toLowerCase())) {
      if (!currentPlan.ok) return <MembershipFailure failure={currentPlan.failure} />;
      if (currentPlan.data.id.toLowerCase() !== membership.planId.toLowerCase() || currentPlan.data.organizationId.toLowerCase() !== membershipResult.organizationId) return <MembershipFailure failure="contract-error" />;
      plans = [currentPlan.data, ...plans];
    }
  }
  if (membership.organizationId.toLowerCase() !== membershipResult.organizationId || plans.some((plan) => plan.organizationId.toLowerCase() !== membershipResult.organizationId)) return <MembershipFailure failure="contract-error" />;
  plans = membershipPlanOptions(plans, membership.planId);
  return <FormWorkspace organization={membershipResult.organization} workspace={membershipResult.workspace} trail={trail}>
    <section aria-labelledby="edit-membership-heading" className="flex flex-col gap-3">
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="edit-membership-heading">Modifier l’abonnement</h1>
      <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Le membre, le site et la salle ne changent pas. Les dates restent celles que vous saisissez : la durée de la formule ne les modifie pas.</p>
      {agreementLocked ? <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Ce rôle peut modifier seulement le statut enregistré. La formule et les dates d’un abonnement existant ne changent pas, car ce rôle ne peut pas voir les règlements liés.</p> : null}
    </section>
    <Card className="max-w-2xl gap-4 rounded-2xl p-5">
      <MembershipValidityView membership={membership} />
    </Card>
    <UnsavedChangesScope>
      <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
        <MembershipForm action={updateMembershipAction} organizationId={membershipResult.organizationId} membership={membership} agreementLocked={agreementLocked} plans={plans.map((plan) => ({ id: plan.id, name: plan.name, price: plan.price, currency: plan.currency, isActive: plan.isActive }))} />
      </Card>
      {agreementLocked ? null : <Card className="max-w-2xl rounded-2xl p-5">
        <LiveFilterForm refreshCurrentPage={!inDialog} className="grid gap-3 sm:grid-cols-[1fr_auto] sm:items-end">
          <input name="organization" type="hidden" value={membershipResult.organizationId} />
          <label className="text-sm font-medium text-foreground" htmlFor="planQ">Rechercher une autre formule<input className="mt-1.5 w-full rounded-lg border border-border bg-background px-3 py-2.5 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm" defaultValue={planQ} id="planQ" maxLength={100} name="planQ" /></label>
        </LiveFilterForm>
      </Card>}
      {morePlans ? <p className="text-sm text-muted-foreground">Plus de 100 formules correspondent. Faites une recherche pour en trouver d’autres.</p> : null}
      <div>
        <FormCancelLink className="inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" href={membershipHref}>Annuler</FormCancelLink>
      </div>
    </UnsavedChangesScope>
  </FormWorkspace>;
}
