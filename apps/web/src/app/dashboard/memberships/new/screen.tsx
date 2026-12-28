import { operationalFieldClass } from "@/components/ui/field";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import { NativeSelect } from "@/components/ui/select";
import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import type { ReactNode } from "react";
import Link from "next/link";
import { FormCancelLink, FormDialogBody } from "@/app/dashboard/_components/dashboard-form-dialog";
import { actionClass } from "@/components/actions";
import { EmptyState } from "@/components/empty-state";
import { UnsavedChangesScope, UnsavedEntry } from "@/components/unsaved-changes";
import { createCustomerApiRequester, type CustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { MembershipFailure } from "../_components/membership-state";
import { MembershipMemberSearch } from "../_components/member-combobox";
import { MembershipForm } from "../_components/membership-form";
import { PrefilledMembership } from "../_components/prefilled-membership";
import { createMembershipAction } from "../actions";
import { canCreateMembership, canRecordMembershipWithCollect, validatePlanPage } from "../contracts";
import { searchId, searchText, type SearchValues } from "../navigation";
import { workspaceHref } from "../../_lib/workspace-href";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { checkoutCapabilities } from "../../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../../deadlines/checkout-workspace";

const LIMIT = 100;
const PATH = "/dashboard/memberships/new";

interface CreationFilters { memberId: string; siteId: string; memberQ: string; planQ: string }

function creationFilters(params: SearchValues): CreationFilters {
  const memberId = searchId(params.memberId);
  if (params.memberId !== undefined && !memberId) throw new Error("Missing member");
  return { memberId, siteId: searchId(params.siteId), memberQ: searchText(params.memberQ), planQ: searchText(params.planQ) };
}

export async function NewMembershipScreen({ searchParams, inDialog = false }: { searchParams: Promise<SearchValues>; inDialog?: boolean }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selected = await selectedOrganization(params.organization, PATH, request);
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  if (typeof organizationId !== "string") return <MembershipFailure failure="validation" />;
  let filters: CreationFilters;
  try { filters = creationFilters(params); }
  catch { return <MembershipFailure failure="validation" />; }
  if (filters.memberId) return <PrefilledMembership organizationId={organizationId.toLowerCase()} {...filters} request={request} inDialog={inDialog} />;
  return <StandardCreation organizationId={organizationId.toLowerCase()} filters={filters} request={request} inDialog={inDialog} />;
}

/**
 * Page chrome for the creation screen. Rendered only after the caller has a
 * verified organization from live context; presentation only.
 */
function CreationWorkspace({ organization, workspace, children, inDialog }: {
  organization: MeContextOrganization; workspace?: SelectedWorkspace; children: ReactNode; inDialog: boolean;
}) {
  const FormWorkspace = inDialog ? FormDialogBody : WorkspaceShell;
  return <FormWorkspace
    organization={organization}
    workspace={workspace}
    back={{ href: workspaceHref("/dashboard/memberships", organization.id), label: "Retour aux abonnements" }}
  >
    <section aria-labelledby="membership-creation-heading" className="flex flex-col gap-3">
      <h1 className="text-2xl font-semibold tracking-tight break-words sm:text-3xl" id="membership-creation-heading">Créer un abonnement</h1>
    </section>
    {children}
  </FormWorkspace>;
}

async function StandardCreation({ organizationId, filters, inDialog, request }: { organizationId: string; filters: CreationFilters; inDialog: boolean; request: CustomerApiRequester }) {
  const plansQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", isActive: "true" });
  if (filters.planQ) plansQuery.set("q", filters.planQ);
  const plansResult = await request({
    path: `/membership-plans?${plansQuery}`, organizationId,
    validateResponse: (value) => validatePlanPage(value, { limit: LIMIT, offset: 0 }),
  });
  let contextOrganization: MeContextOrganization;
  let workspace: SelectedWorkspace | undefined;
  if (plansResult.ok) {
    contextOrganization = plansResult.organization;
    workspace = plansResult.workspace;
  }
  else if (plansResult.failure !== "forbidden") return <MembershipFailure failure={plansResult.failure} />;
  else {
    const context = await request.getContext();
    if (!context.ok) {
      return <MembershipFailure failure={context.reason === "unauthenticated" ? "unauthenticated" : context.reason === "forbidden" ? "forbidden" : "unavailable"} code={context.code} />;
    }
    const found = context.context.organizations.find((item) => item.id.toLowerCase() === organizationId);
    if (!found) return <MembershipFailure failure="forbidden" />;
    contextOrganization = found;
    workspace = {
      user: context.context.user,
      organization: found,
      organizationCount: context.context.organizations.length,
      platformAdmin: context.context.platformAdmin,
    };
  }
  if (!canCreateMembership(contextOrganization)) {
    return <CreationWorkspace inDialog={inDialog} organization={contextOrganization} workspace={workspace}><p className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground">{contextOrganization.status !== "active" ? "Cette salle est en lecture seule tant qu’elle n’est pas active." : contextOrganization.role === "custom" ? "Ce rôle ne permet pas de créer un abonnement." : "Aucun site actif autorisé n’est disponible pour créer un abonnement."}</p></CreationWorkspace>;
  }
  if (!plansResult.ok) return <MembershipFailure failure={plansResult.failure} />;
  const wrongPlans = plansResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId || !item.isActive);
  if (wrongPlans) return <MembershipFailure failure="contract-error" />;
  const organization = plansResult.organization;
  if (organization.status !== "active") return <CreationWorkspace inDialog={inDialog} organization={organization} workspace={workspace}><p className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground">Cette salle est en lecture seule tant qu’elle n’est pas active.</p></CreationWorkspace>;
  return <CreationWorkspace inDialog={inDialog} organization={organization} workspace={workspace}>
    <UnsavedChangesScope>
      <ChoiceFilters organization={organization} filters={filters} inDialog={inDialog} />
      <MembershipMemberSearch key={`${organization.id}:${filters.siteId}`} initialQuery={filters.memberQ}>
        <CreationForm organization={organization} filters={filters} plans={plansResult.data.items} />
      </MembershipMemberSearch>
      {inDialog ? <div>
        <FormCancelLink className={workspaceLinkClass} href={workspaceHref("/dashboard/memberships", organizationId)}>Retour aux abonnements</FormCancelLink>
      </div> : null}
    </UnsavedChangesScope>
    {plansResult.data.hasMore ? <p className="text-sm text-muted-foreground">Plus de 100 formules correspondent. Précisez la recherche pour voir d’autres choix.</p> : null}
  </CreationWorkspace>;
}

function ChoiceFilters({ organization, filters, inDialog }: { organization: MeContextOrganization; filters: CreationFilters; inDialog: boolean }) {
  return <LiveFilterForm refreshCurrentPage={!inDialog} className="grid gap-4 rounded-2xl border border-border bg-card p-5 sm:grid-cols-2 sm:p-6">
    <input name="organization" type="hidden" value={organization.id} />
    <input name="memberQ" type="hidden" value={filters.memberQ} />
    <UnsavedEntry><label className="flex flex-col gap-1.5 text-sm font-medium text-foreground" htmlFor="membership-create-siteId">Site<NativeSelect className={operationalFieldClass} defaultValue={filters.siteId} id="membership-create-siteId" name="siteId"><option value="">Choisir un site</option>{organization.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</NativeSelect></label></UnsavedEntry>
    <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground" htmlFor="membership-create-planQ">Rechercher une formule<input className={operationalFieldClass} defaultValue={filters.planQ} id="membership-create-planQ" maxLength={100} name="planQ" /></label>
  </LiveFilterForm>;
}

function CreationForm({ organization, filters, plans }: {
  organization: MeContextOrganization; filters: CreationFilters;
  plans: Array<{ id: string; name: string; price: string; currency: string; durationMonths: number; isActive: boolean }>;
}) {
  const site = organization.sites.find((entry) => entry.id.toLowerCase() === filters.siteId);
  if (!site) return <p className="rounded-2xl border border-border bg-card p-5 text-sm text-muted-foreground">Choisissez un site pour voir ses membres.</p>;
  if (!plans.length) {
    if (filters.planQ) {
      return <EmptyState
        title="Aucune formule active ne correspond"
        description="Essayez une autre recherche ou effacez-la pour voir les formules actives."
        action={<Link
          className={actionClass("secondary")}
          href={workspaceHref(PATH, organization.id, { siteId: site.id, memberQ: filters.memberQ })}
          prefetch={false}
          replace
          scroll={false}
        >Effacer la recherche</Link>}
      />;
    }
    const isOwner = organization.role === "owner";
    return <EmptyState
      title="Aucune formule active"
      description={isOwner
        ? "Ajoutez ou réactivez une formule avant de créer un abonnement."
        : "Demandez au propriétaire d’ajouter ou de réactiver une formule avant de créer un abonnement."}
      action={isOwner ? <Link
        className={actionClass("primary")}
        href={workspaceHref("/dashboard/plans", organization.id)}
        prefetch={false}
      >Ouvrir les formules</Link> : undefined}
    />;
  }
  return <CheckoutWorkspace capabilities={checkoutCapabilities(organization)}>
    <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 sm:p-7">
      <p className="text-sm text-muted-foreground">Choisissez la formule et la date de début, vérifiez le prix et la fin de l’abonnement, puis choisissez le paiement.</p>
      <MembershipForm action={createMembershipAction} canCollect={canRecordMembershipWithCollect(organization)} cashPinRequired={organization.cashPinRequired} organizationId={organization.id} siteId={site.id} sites={organization.sites} memberPicker plans={plans} />
    </section>
  </CheckoutWorkspace>;
}
