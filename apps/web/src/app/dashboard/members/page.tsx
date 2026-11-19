import Link from "next/link";

import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { createMemberAction } from "./actions";
import { AddMemberDialog } from "./_components/add-member-dialog";
import { MemberForm } from "./_components/member-form";
import { MemberFailure } from "./_components/member-state";
import { MembersWorkspace } from "./_components/members-workspace";
import { canCreateMember, canFilterBySite, memberPageResponseValidator, validUuid, type MemberPage } from "./contracts";
import { selectedOrganization } from "./workspace";

export const dynamic = "force-dynamic";
const LIMIT = 25;

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-semibold text-emerald-300 transition-colors hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const PAGE_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-4 text-sm font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const SELECT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground focus-visible:border-emerald-300 focus-visible:ring-3 focus-visible:ring-emerald-300/50 focus-visible:outline-none";

interface SearchParams {
  organization?: string | string[];
  q?: string | string[];
  siteId?: string | string[];
  status?: string | string[];
  offset?: string | string[];
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const selection = await selectedOrganization(params.organization, "/dashboard/members");
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <MemberFailure failure="validation" />;

  const q = typeof params.q === "string" ? params.q.trim() : "";
  const siteId = typeof params.siteId === "string" ? params.siteId : "";
  const status = typeof params.status === "string" ? params.status : "";
  const offsetRaw = typeof params.offset === "string" ? params.offset : "0";
  const offset = /^\d+$/.test(offsetRaw) ? Number(offsetRaw) : -1;
  if ((params.q !== undefined && typeof params.q !== "string") || (params.siteId !== undefined && typeof params.siteId !== "string") ||
      (params.status !== undefined && typeof params.status !== "string") || (params.offset !== undefined && typeof params.offset !== "string") ||
      q.length > 100 || (siteId && !validUuid(siteId)) || (status && status !== "active" && status !== "inactive") ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    return <MemberFailure failure="validation" />;
  }

  const query = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
  if (q) query.set("q", q);
  if (siteId) query.set("siteId", siteId.toLowerCase());
  if (status) query.set("status", status);
  const result = await requestCustomerApi<MemberPage>({
    path: `/members?${query.toString()}`,
    organizationId: selection.organizationId,
    validateResponse: memberPageResponseValidator(selection.organizationId, LIMIT, offset),
  });
  if (!result.ok) return <MemberFailure failure={result.failure} />;
  const organization = result.organization;
  const readOnly = organization.status !== "active";
  const sites = organization.sites;
  // Presentation only: a custom role sees Add member only with the live
  // members.create grant; the API enforces it again on dispatch.
  const canCreate = canCreateMember(organization);
  const next = result.data.hasMore ? `/dashboard/members?organization=${encodeURIComponent(result.organizationId)}&offset=${offset + LIMIT}${q ? `&q=${encodeURIComponent(q)}` : ""}${siteId ? `&siteId=${encodeURIComponent(siteId)}` : ""}${status ? `&status=${status}` : ""}` : null;
  const previous = offset > 0 ? `/dashboard/members?organization=${encodeURIComponent(result.organizationId)}&offset=${Math.max(0, offset - LIMIT)}${q ? `&q=${encodeURIComponent(q)}` : ""}${siteId ? `&siteId=${encodeURIComponent(siteId)}` : ""}${status ? `&status=${status}` : ""}` : null;

  return (
    <MembersWorkspace organization={organization}>
      <section aria-labelledby="members-heading" className="flex flex-col gap-3">
        <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">
          {DASHBOARD_EYEBROW}
        </p>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 flex-col gap-2">
            <h1
              className="text-3xl font-semibold tracking-tight break-words sm:text-4xl"
              id="members-heading"
            >
              Members
            </h1>
            <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
              {readOnly
                ? "This organization is read-only. You can still view members allowed by your current access."
                : "Find and manage gym members in the selected organization."}
            </p>
          </div>
          {canCreate ? (
            <AddMemberDialog organizationName={organization.name}>
              <MemberForm
                action={createMemberAction}
                organizationId={result.organizationId}
                sites={sites.map(({ id, name }) => ({ id, name }))}
              />
            </AddMemberDialog>
          ) : null}
        </div>
      </section>

      {!readOnly && sites.length === 0 ? (
        <p className="rounded-xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground">
          No site access is available in the current context for member creation. Existing members can still be viewed when authorized.
        </p>
      ) : null}

      <Card className="gap-4 rounded-2xl p-5">
        <h2 className="sr-only" id="member-filters-heading">
          Filter members
        </h2>
        <form
          key={JSON.stringify([result.organizationId, q, siteId, status])}
          aria-labelledby="member-filters-heading"
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
          method="GET"
        >
          <input name="organization" type="hidden" value={result.organizationId} />
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor="member-search">Search members</Label>
            <Input
              className="h-11 rounded-lg border-border bg-background px-3 dark:bg-background"
              defaultValue={q}
              id="member-search"
              maxLength={100}
              name="q"
            />
          </div>
          {canFilterBySite(organization) ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="member-site">Site</Label>
              <select className={SELECT_CLASS} defaultValue={siteId} id="member-site" name="siteId">
                <option value="">All authorized sites</option>
                {sites.map((site) => (
                  <option key={site.id} value={site.id}>
                    {site.name}
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <p className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium">Site</span>
              <span className="leading-relaxed text-muted-foreground">No site choices are available in this context. Authorized records remain visible.</span>
            </p>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="member-status">Status</Label>
            <select className={SELECT_CLASS} defaultValue={status} id="member-status" name="status">
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </select>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:col-span-2 lg:col-span-4">
            <Button
              className="h-11 bg-emerald-500 px-4 text-slate-950 hover:bg-emerald-400 focus-visible:ring-emerald-300"
              type="submit"
            >
              Apply filters
            </Button>
            <Link
              className={LINK_CLASS}
              href={`/dashboard/members?organization=${encodeURIComponent(result.organizationId)}`}
            >
              Clear filters
            </Link>
          </div>
        </form>
      </Card>

      {result.data.items.length === 0 ? (
        <Card className="gap-2 rounded-2xl p-6">
          <h2 className="text-lg font-semibold">
            {q || siteId || status ? "No matching members" : "No members yet"}
          </h2>
          <p className="text-sm leading-relaxed text-muted-foreground">
            {q || siteId || status
              ? "Change or clear the filters to see other members."
              : canCreate
                ? "Create a member to get started."
                : "Authorized records will appear here when available."}
          </p>
        </Card>
      ) : (
        <Card className="gap-0 overflow-hidden rounded-2xl p-0">
          <ul className="divide-y divide-border">
            {result.data.items.map((member) => (
              <li
                className="flex flex-wrap items-center justify-between gap-3 px-5 py-4"
                key={member.id}
              >
                <div className="min-w-0">
                  <p className="font-medium break-words">
                    {member.firstName} {member.lastName}
                  </p>
                  <p className="mt-1 text-sm break-words text-muted-foreground">
                    {member.email ?? member.phone ?? "No contact details"} · {member.status}
                  </p>
                </div>
                <Link
                  className={LINK_CLASS}
                  href={`/dashboard/members/${encodeURIComponent(member.id)}?organization=${encodeURIComponent(result.organizationId)}`}
                >
                  View member
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <nav aria-label="Member pages" className="flex flex-wrap items-center justify-between gap-3">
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
    </MembersWorkspace>
  );
}
