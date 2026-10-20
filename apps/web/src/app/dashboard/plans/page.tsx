import Link from "next/link";

import { ActionLink } from "@/components/actions";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { planReadDeniedMessage, validateMembershipPlanPage, validPlanUuid, type MembershipPlanPage } from "./contracts";
import { PlanFailure, PlanShell } from "./_components/plan-state";
import { ensurePlanSelection, planWorkspace } from "./workspace";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const MAX_OFFSET = 100000;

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
    <PlanShell organizationId={result.organizationId} title="Membership plans">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <p className="max-w-2xl text-sm leading-relaxed text-slate-300">
          {result.organization.status === "active"
            ? result.organization.role === "custom"
              ? "Your role can view the membership plans of this organization. Only an Owner can create or change them."
              : "Plans describe the available membership terms. Managers can view plans; Owners can manage them."
            : "This organization is read-only. You can view plans allowed by your current access."}
        </p>
        {canWrite ? <ActionLink emphasis="primary" href={`/dashboard/plans/new?organization=${encodeURIComponent(result.organizationId)}`}>Add plan</ActionLink> : null}
      </div>
      <form className="grid gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-[1fr_12rem_auto_auto] sm:items-end" method="GET">
        <input name="organization" type="hidden" value={result.organizationId} />
        <label className="text-sm text-slate-200" htmlFor="q">Search plans
          <input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={q} id="q" maxLength={100} name="q" />
        </label>
        <label className="text-sm text-slate-200" htmlFor="status">Status
          <select className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={status} id="status" name="status">
            <option value="">All plans</option><option value="active">Active</option><option value="inactive">Inactive</option>
          </select>
        </label>
        <button className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" type="submit">Apply filters</button>
        <Link className="text-sm text-emerald-300 underline" href={`/dashboard/plans?organization=${encodeURIComponent(result.organizationId)}`}>Clear filters</Link>
      </form>
      {result.data.items.length === 0 ? (
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <h2 className="text-lg font-semibold">{q || status ? "No matching plans" : "No plans yet"}</h2>
          <p className="mt-2 text-sm text-slate-300">{q || status ? "Change or clear the filters to see other plans." : canWrite ? "Create a plan to get started." : "Plans will appear here when available."}</p>
        </section>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
          <ul className="divide-y divide-slate-800">
            {result.data.items.map((plan) => (
              <li className="flex flex-wrap items-center justify-between gap-3 p-4" key={plan.id}>
                <div className="min-w-0">
                  <p className="font-medium">{plan.name}</p>
                  <p className="mt-1 text-sm text-slate-400">{plan.price} {plan.currency} · {plan.durationMonths} {plan.durationMonths === 1 ? "month" : "months"} · {plan.isActive ? "Active" : "Inactive"}</p>
                </div>
                <Link className="text-sm font-semibold text-emerald-300 underline" href={`/dashboard/plans/${encodeURIComponent(plan.id)}?organization=${encodeURIComponent(result.organizationId)}`}>View plan</Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <nav aria-label="Plan pages" className="flex justify-between">
        {previous ? <Link className="text-emerald-300 underline" href={previous}>Previous page</Link> : <span />}
        <span className="text-sm text-slate-400">Showing {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}</span>
        {next ? <Link className="text-emerald-300 underline" href={next}>Next page</Link> : null}
      </nav>
    </PlanShell>
  );
}

function planPageHref(organizationId: string, offset: number, q: string, status: string): string {
  const params = new URLSearchParams({ organization: organizationId, offset: String(offset) });
  if (q) params.set("q", q);
  if (status) params.set("status", status);
  return `/dashboard/plans?${params.toString()}`;
}
