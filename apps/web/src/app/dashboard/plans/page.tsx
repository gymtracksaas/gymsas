import { Pagination } from "@/components/pagination";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import { NativeSelect } from "@/components/ui/select";
import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { formatPrice } from "@/lib/format";
import { canReadPlans, findCreatedPlan, planReadDeniedMessage, validateMembershipPlanPage, validPlanUuid, type MembershipPlanPage } from "./contracts";
import { PlanCreatedBanner } from "./_components/plan-created-banner";
import { PlanFailure } from "./_components/plan-state";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { hasAppliedFilter } from "../_lib/applied-filters";
import { WorkspaceShell } from "../_components/workspace-shell";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const MAX_OFFSET = 100000;

const PRIMARY_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg bg-primary px-4 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

interface SearchParams {
  organization?: string | string[];
  q?: string | string[];
  status?: string | string[];
  offset?: string | string[];
  created?: string | string[];
}

export default async function PlansPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, "/dashboard/plans", request);
  if ("failure" in selection) return <PlanFailure failure={selection.failure} />;

  const organizationId = params.organization;
  const clearHref = hasAppliedFilter(params) && typeof organizationId === "string" && validPlanUuid(organizationId)
    ? `/dashboard/plans?organization=${encodeURIComponent(organizationId)}`
    : undefined;
  const q = typeof params.q === "string" ? params.q.trim() : "";
  const status = typeof params.status === "string" ? params.status : "";
  const offsetRaw = typeof params.offset === "string" ? params.offset : "0";
  const offset = /^\d+$/.test(offsetRaw) ? Number(offsetRaw) : -1;
  if (typeof organizationId !== "string" || !validPlanUuid(organizationId) ||
      (params.q !== undefined && typeof params.q !== "string") ||
      (params.status !== undefined && typeof params.status !== "string") ||
      (params.offset !== undefined && typeof params.offset !== "string") || q.length > 100 ||
      (status !== "" && status !== "active" && status !== "inactive") ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    return <PlanFailure clearHref={clearHref} failure="validation" />;
  }

  const query = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
  if (q) query.set("q", q);
  if (status) query.set("isActive", status === "active" ? "true" : "false");
  const result = await request<MembershipPlanPage>({
    path: `/membership-plans?${query.toString()}`,
    organizationId,
    authorizeOrganization: canReadPlans,
    validateResponse: (value) => validateMembershipPlanPage(value, { limit: LIMIT, offset }),
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(organizationId, request, result);
      if (refused) {
        return <WorkspaceRefusal clearHref={clearHref} organization={refused.organization} workspace={refused.workspace} page="plans" title="Formules indisponibles" message={planReadDeniedMessage(refused.organization)} />;
      }
    }
    return <PlanFailure clearHref={clearHref} failure={result.failure} />;
  }
  const { organization } = result;
  const canWrite = organization.role === "owner" && organization.status === "active";
  const createdPlan = findCreatedPlan(result.data.items, params.created, result.organizationId);

  return (
    <WorkspaceShell organization={organization} workspace={result.workspace} trail={[{ label: "Formules" }]}>
      <PageHeader
        actions={
          canWrite ? (
            <Link className={PRIMARY_LINK_CLASS} href={`/dashboard/plans/new?organization=${encodeURIComponent(organizationId)}`} scroll={false} prefetch={false}>Ajouter une formule</Link>
          ) : null
        }
        description={
          organization.status === "active"
            ? organization.role === "custom"
              ? "Votre rôle permet de voir les formules de cette salle. Seul un propriétaire peut les créer ou les modifier."
              : "Les formules décrivent les conditions des abonnements. Un Manager peut les voir ; un propriétaire peut les gérer."
            : "Cette salle est en lecture seule. Vous pouvez voir les formules que votre accès actuel autorise."
        }
        headingId="plans-heading"
        title="Formules"
      />

      {createdPlan ? <PlanCreatedBanner key={createdPlan.id} planId={createdPlan.id} planName={createdPlan.name} /> : null}

      <Card className="gap-4 rounded-2xl p-5">
        <h2 className="sr-only" id="plan-filters-heading">
          Filtrer les formules
        </h2>
        <LiveFilterForm
          aria-labelledby="plan-filters-heading"
          className="grid gap-4 sm:grid-cols-[1fr_12rem] sm:items-end"
        >
          <input name="organization" type="hidden" value={organizationId} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="q">Rechercher des formules</Label>
            <Input
              className="h-11 rounded-lg border-border bg-background px-3 dark:bg-background"
              defaultValue={q}
              id="q"
              maxLength={100}
              name="q"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="status">Statut</Label>
            <NativeSelect defaultValue={status} id="status" name="status">
              <option value="">Toutes les formules</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </NativeSelect>
          </div>
          {clearHref ? (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:col-span-2">
              <Link data-clear-filters className={workspaceLinkClass} href={clearHref} prefetch={false}>
                Réinitialiser
              </Link>
            </div>
          ) : null}
        </LiveFilterForm>
      </Card>

      <PlanRows result={result} offset={offset} q={q} status={status} canWrite={canWrite} />
    </WorkspaceShell>
  );
}

function planPageHref(organizationId: string, offset: number, q: string, status: string): string {
  const params = new URLSearchParams({ organization: organizationId, offset: String(offset) });
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  return `/dashboard/plans?${params.toString()}`;
}

function PlanRows({ result, offset, q, status, canWrite }: { result: { data: MembershipPlanPage; organizationId: string }; offset: number; q: string; status: string; canWrite: boolean }) {
  if (result.data.items.some((plan) => plan.organizationId.toLowerCase() !== result.organizationId)) {
    return <PlanFailure embedded failure="contract-error" />;
  }

  const next = result.data.hasMore && offset <= MAX_OFFSET - LIMIT ? planPageHref(result.organizationId, offset + LIMIT, q, status) : null;
  const previous = offset > 0 ? planPageHref(result.organizationId, Math.max(0, offset - LIMIT), q, status) : null;

  return <>
    {result.data.items.length === 0 ? (
      <EmptyState
        description={q || status ? "Modifiez ou réinitialisez les filtres pour voir d’autres formules." : canWrite ? "Créez une formule pour commencer." : "Les formules apparaîtront ici."}
        title={q || status ? "Aucune formule ne correspond" : "Aucune formule pour le moment"}
      />
    ) : (
      <Card className="gap-0 overflow-hidden rounded-2xl p-0">
        <ul className="divide-y divide-border">
          {result.data.items.map((plan) => (
            <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4" key={plan.id}>
              <div className="min-w-0">
                <p className="font-medium break-words">{plan.name}</p>
                <p className="mt-1 text-sm break-words text-muted-foreground">
                  {formatPrice(plan.price, plan.currency)} · {plan.durationMonths} mois · {plan.isActive ? "Active" : "Inactive"}
                </p>
              </div>
              <Link
                className={workspaceLinkClass}
                href={`/dashboard/plans/${encodeURIComponent(plan.id)}?organization=${encodeURIComponent(result.organizationId)}`}
                prefetch={false}
              >
                Voir la formule
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    )}

    <Pagination label="Pages des formules" previous={previous} next={next}>
      Résultats {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}
    </Pagination>
  </>;
}
