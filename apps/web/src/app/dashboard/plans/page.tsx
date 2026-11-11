import Link from "next/link";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { planReadDeniedMessage, validateMembershipPlanPage, validPlanUuid, type MembershipPlanPage } from "./contracts";
import { PlanFailure } from "./_components/plan-state";
import { ensurePlanSelection, planWorkspace } from "./workspace";
import { WorkspaceShell } from "../_components/workspace-shell";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const MAX_OFFSET = 100000;

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-semibold text-emerald-300 transition-colors hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const PRIMARY_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg bg-emerald-500 px-4 font-semibold text-slate-950 transition-colors hover:bg-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const PAGE_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const SELECT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground focus-visible:border-emerald-300 focus-visible:ring-3 focus-visible:ring-emerald-300/50 focus-visible:outline-none";

interface SearchParams {
  organization?: string | string[];
  q?: string | string[];
  status?: string | string[];
  offset?: string | string[];
}

export default async function PlansPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const selection = await ensurePlanSelection(params.organization, "/dashboard/plans");
  if (selection) return <PlanFailure failure={selection.failure} />;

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
  const result = await requestCustomerApi<MembershipPlanPage>({
    path: `/membership-plans?${query.toString()}`,
    organizationId,
    validateResponse: (value) => validateMembershipPlanPage(value, { limit: LIMIT, offset }),
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      // The API is authoritative. Fresh context names the real reason for the
      // denial, so the page never claims an outage for a permission decision.
      const workspace = await planWorkspace(params.organization);
      const organization = "organization" in workspace ? workspace.organization : undefined;
      return <PlanFailure failure="forbidden" message={planReadDeniedMessage(organization)} />;
    }
    return <PlanFailure failure={result.failure} />;
  }
  if (result.data.items.some((plan) => plan.organizationId.toLowerCase() !== result.organizationId)) {
    return <PlanFailure failure="contract-error" />;
  }

  const canWrite = result.organization.role === "owner" && result.organization.status === "active";
  const next = result.data.hasMore && offset <= MAX_OFFSET - LIMIT ? planPageHref(result.organizationId, offset + LIMIT, q, status) : null;
  const previous = offset > 0 ? planPageHref(result.organizationId, Math.max(0, offset - LIMIT), q, status) : null;

  return (
    <WorkspaceShell activeKey="plans" organization={result.organization} trail={[{ label: "Plans" }]}>
      <section aria-labelledby="plans-heading" className="flex flex-col gap-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">
          {DASHBOARD_EYEBROW}
        </p>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <h1
              className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
              id="plans-heading"
            >
              Membership plans
            </h1>
            <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
              {result.organization.status === "active"
                ? result.organization.role === "custom"
                  ? "Your role can view the membership plans of this organization. Only an Owner can create or change them."
                  : "Plans describe the available membership terms. Managers can view plans; Owners can manage them."
                : "This organization is read-only. You can view plans allowed by your current access."}
            </p>
          </div>
          {canWrite ? <Link className={PRIMARY_LINK_CLASS} href={`/dashboard/plans/new?organization=${encodeURIComponent(result.organizationId)}`}>Add plan</Link> : null}
        </div>
      </section>

      <Card className="gap-4 rounded-2xl p-5">
        <h2 className="sr-only" id="plan-filters-heading">
          Filter plans
        </h2>
        <form
          aria-labelledby="plan-filters-heading"
          className="grid gap-4 sm:grid-cols-[1fr_12rem] sm:items-end"
          method="GET"
        >
          <input name="organization" type="hidden" value={result.organizationId} />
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
            <select className={SELECT_CLASS} defaultValue={status} id="status" name="status">
              <option value="">All plans</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:col-span-2">
            <Button
              className="h-11 bg-emerald-500 px-4 text-slate-950 hover:bg-emerald-400 focus-visible:ring-emerald-300"
              type="submit"
            >
              Apply filters
            </Button>
            <Link
              className={LINK_CLASS}
              href={`/dashboard/plans?organization=${encodeURIComponent(result.organizationId)}`}
            >
              Clear filters
            </Link>
          </div>
        </form>
      </Card>

      {result.data.items.length === 0 ? (
        <Card className="gap-2 rounded-2xl p-6">
          <h2 className="text-lg font-semibold">
            {q || status ? "No matching plans" : "No plans yet"}
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {q || status ? "Change or clear the filters to see other plans." : canWrite ? "Create a plan to get started." : "Plans will appear here when available."}
          </p>
        </Card>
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
                  className={LINK_CLASS}
                  href={`/dashboard/plans/${encodeURIComponent(plan.id)}?organization=${encodeURIComponent(result.organizationId)}`}
                >
                  View plan
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <nav aria-label="Plan pages" className="flex flex-wrap items-center justify-between gap-3">
        {previous ? (
          <Link className={PAGE_LINK_CLASS} href={previous}>
            Previous page
          </Link>
        ) : (
          <span />
        )}
        <span className="text-sm text-muted-foreground">
          Showing {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}
        </span>
        {next ? (
          <Link className={PAGE_LINK_CLASS} href={next}>
            Next page
          </Link>
        ) : null}
      </nav>
    </WorkspaceShell>
  );
}

function planPageHref(organizationId: string, offset: number, q: string, status: string): string {
  const params = new URLSearchParams({ organization: organizationId, offset: String(offset) });
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  return `/dashboard/plans?${params.toString()}`;
}
