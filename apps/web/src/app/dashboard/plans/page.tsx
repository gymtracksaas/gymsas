import { Pagination } from "@/components/pagination";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import { NativeSelect } from "@/components/ui/select";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { Suspense } from "react";
import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import { ListRowsSkeleton } from "../_components/loading-skeletons";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createCustomerApiRequester, type CustomerApiResult } from "@/lib/api/customer-api";
import { canReadPlans, planReadDeniedMessage, validateMembershipPlanPage, validPlanUuid, type MembershipPlanPage } from "./contracts";
import { PlanFailure } from "./_components/plan-state";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";
import { planWorkspace } from "./plan-access";
import { WorkspaceShell } from "../_components/workspace-shell";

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
}

export default async function PlansPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, "/dashboard/plans", request);
  if ("failure" in selection) return <PlanFailure failure={selection.failure} />;

  const organizationId = params.organization;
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
    return <PlanFailure failure="validation" />;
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
    if (result.failure !== "forbidden") return <PlanFailure failure={result.failure} />;
    const workspace = await planWorkspace(organizationId, request);
    if ("failure" in workspace) return <PlanFailure failure={workspace.failure} />;
    return <PlanFailure failure="forbidden" message={canReadPlans(workspace.organization) ? undefined : planReadDeniedMessage(workspace.organization)} />;
  }
  const { organization } = result;
  const plans = Promise.resolve(result);
  const canWrite = organization.role === "owner" && organization.status === "active";

  return (
    <WorkspaceShell organization={organization} workspace={result.workspace} trail={[{ label: "Plans" }]}>
      <PageHeader
        actions={
          canWrite ? (
            <Link className={PRIMARY_LINK_CLASS} href={`/dashboard/plans/new?organization=${encodeURIComponent(organizationId)}`} scroll={false} prefetch={false}>Add plan</Link>
          ) : null
        }
        description={
          organization.status === "active"
            ? organization.role === "custom"
              ? "Your role can view the membership plans of this organization. Only an Owner can create or change them."
              : "Plans describe the available membership terms. Managers can view plans; Owners can manage them."
            : "This organization is read-only. You can view plans allowed by your current access."
        }
        headingId="plans-heading"
        title="Membership plans"
      />

      <Card className="gap-4 rounded-2xl p-5">
        <h2 className="sr-only" id="plan-filters-heading">
          Filter plans
        </h2>
        <LiveFilterForm
          aria-labelledby="plan-filters-heading"
          className="grid gap-4 sm:grid-cols-[1fr_12rem] sm:items-end"
        >
          <input name="organization" type="hidden" value={organizationId} />
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="q">Search plans</Label>
            <Input
              className="h-11 rounded-lg border-border bg-background px-3 dark:bg-background"
              defaultValue={q}
              id="q"
              maxLength={100}
              name="q"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="status">Status</Label>
            <NativeSelect defaultValue={status} id="status" name="status">
              <option value="">All plans</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </NativeSelect>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:col-span-2">
            <Link data-clear-filters
              className={workspaceLinkClass}
              href={`/dashboard/plans?organization=${encodeURIComponent(organizationId)}`}
              prefetch={false}
            >
              Clear filters
            </Link>
          </div>
        </LiveFilterForm>
      </Card>

      <Suspense fallback={<ListRowsSkeleton label="Loading plans" />}>
        <PlanRows plans={plans} organization={organization} offset={offset} q={q} status={status} canWrite={canWrite} />
      </Suspense>
    </WorkspaceShell>
  );
}

function planPageHref(organizationId: string, offset: number, q: string, status: string): string {
  const params = new URLSearchParams({ organization: organizationId, offset: String(offset) });
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  return `/dashboard/plans?${params.toString()}`;
}

async function PlanRows({ plans, organization, offset, q, status, canWrite }: { plans: Promise<CustomerApiResult<MembershipPlanPage>>; organization: MeContextOrganization; offset: number; q: string; status: string; canWrite: boolean }) {
  const result = await plans;
  if (!result.ok) {
    if (result.failure === "forbidden") {
      return <PlanFailure embedded failure="forbidden" message={planReadDeniedMessage(organization)} />;
    }
    return <PlanFailure embedded failure={result.failure} />;
  }
  if (result.data.items.some((plan) => plan.organizationId.toLowerCase() !== result.organizationId)) {
    return <PlanFailure embedded failure="contract-error" />;
  }

  const next = result.data.hasMore && offset <= MAX_OFFSET - LIMIT ? planPageHref(result.organizationId, offset + LIMIT, q, status) : null;
  const previous = offset > 0 ? planPageHref(result.organizationId, Math.max(0, offset - LIMIT), q, status) : null;

  return <>
    {result.data.items.length === 0 ? (
      <EmptyState
        description={q || status ? "Change or clear the filters to see other plans." : canWrite ? "Create a plan to get started." : "Plans will appear here when available."}
        title={q || status ? "No matching plans" : "No plans yet"}
      />
    ) : (
      <Card className="gap-0 overflow-hidden rounded-2xl p-0">
        <ul className="divide-y divide-border">
          {result.data.items.map((plan) => (
            <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-4" key={plan.id}>
              <div className="min-w-0">
                <p className="font-medium break-words">{plan.name}</p>
                <p className="mt-1 text-sm break-words text-muted-foreground">
                  {plan.price} {plan.currency} · {plan.durationMonths} {plan.durationMonths === 1 ? "month" : "months"} · {plan.isActive ? "Active" : "Inactive"}
                </p>
              </div>
              <Link
                className={workspaceLinkClass}
                href={`/dashboard/plans/${encodeURIComponent(plan.id)}?organization=${encodeURIComponent(result.organizationId)}`}
                prefetch={false}
              >
                View plan
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    )}

    <Pagination label="Plan pages" previous={previous} next={next}>
      Showing {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}
    </Pagination>
  </>;
}
