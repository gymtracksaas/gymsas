import { Suspense } from "react";
import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import { ListRowsSkeleton } from "../_components/loading-skeletons";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createCustomerApiRequester, type CustomerApiRequester } from "@/lib/api/customer-api";
import { createMemberAction } from "./actions";
import { AddMemberDialog } from "./_components/add-member-dialog";
import { MemberForm } from "./_components/member-form";
import { MemberFailure } from "./_components/member-state";
import { MembersWorkspace } from "./_components/members-workspace";
import { canRegisterAndCollect } from "../deadlines/contracts";
import { checkoutCapabilities } from "../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../deadlines/checkout-workspace";
import { CodeButton } from "../deadlines/checkout-triggers";
import { canCreateMember, canFilterBySite, customGrantedPermissions, memberDetailHref, memberListHref, memberPageResponseValidator, validUuid, type MemberListFilters, type MemberPage } from "./contracts";
import { REGISTER_COLLECT_LABEL } from "./register-contract";
import { selectedOrganization } from "./workspace";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const MAX_OFFSET = 100_000;

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const PAGE_LINK_CLASS =
  "inline-flex min-h-11 items-center rounded-lg border border-border px-4 no-underline text-sm font-medium transition-colors hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const SELECT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none";

interface SearchParams extends MemberListFilters {
  organization?: string | string[];
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const selection = await selectedOrganization(params.organization, "/dashboard/members");
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string" || !validUuid(selection.organizationId)) return <MemberFailure failure="validation" />;

  const q = typeof params.q === "string" ? params.q.trim() : "";
  const siteId = typeof params.siteId === "string" ? params.siteId : "";
  const status = typeof params.status === "string" ? params.status : "";
  const offsetRaw = typeof params.offset === "string" ? params.offset : "0";
  const offset = /^\d+$/.test(offsetRaw) ? Number(offsetRaw) : -1;
  if ((params.q !== undefined && typeof params.q !== "string") || (params.siteId !== undefined && typeof params.siteId !== "string") ||
      (params.status !== undefined && typeof params.status !== "string") || (params.offset !== undefined && typeof params.offset !== "string") ||
      q.length > 100 || (siteId && !validUuid(siteId)) || (status && status !== "active" && status !== "inactive") ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    return <MemberFailure failure="validation" />;
  }

  const query = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
  if (q) query.set("q", q);
  if (siteId) query.set("siteId", siteId.toLowerCase());
  if (status) query.set("status", status);
  const request = createCustomerApiRequester();
  const context = await request.getContext();
  if (!context.ok) return <MemberFailure failure={context.reason} />;
  const selectedId = selection.organizationId.toLowerCase();
  const organization = context.context.organizations.find(item => item.id.toLowerCase() === selectedId);
  if (!organization || (organization.role === "custom" && !customGrantedPermissions(organization).includes("members.read"))) return <MemberFailure failure="forbidden" />;
  const organizationId = organization.id;

  const readOnly = organization.status !== "active";
  const sites = organization.sites;
  // Presentation only: a custom role sees Add member only with the live
  // members.create grant; the API enforces it again on dispatch.
  const canCreate = canCreateMember(organization);
  const registerHref = canRegisterAndCollect(organization)
    ? `/dashboard/members/register?organization=${encodeURIComponent(organizationId)}`
    : null;
  const filters = { q: q || undefined, siteId: siteId || undefined, status: status || undefined };
  return (
    <MembersWorkspace organization={organization}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization, "en")}>
      <PageHeader
        actions={
          <>
            <CodeButton />
            {registerHref ? (
              <Link className={PAGE_LINK_CLASS} href={registerHref}>
                {REGISTER_COLLECT_LABEL}
              </Link>
            ) : null}
            {canCreate ? (
              <AddMemberDialog organizationName={organization.name}>
                <MemberForm
                  action={createMemberAction}
                  organizationId={organizationId}
                  sites={sites.map(({ id, name }) => ({ id, name }))}
                />
              </AddMemberDialog>
            ) : null}
          </>
        }
        description={
          readOnly
            ? "This organization is read-only. You can still view members allowed by your current access."
            : "Find and manage gym members in the selected organization."
        }
        headingId="members-heading"
        title="Members"
      />

      {!readOnly && sites.length === 0 ? (
        <p className="rounded-xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground">
          No site access is available in the current context for member creation. Existing members can still be viewed when authorized.
        </p>
      ) : null}

      <Card className="gap-4 rounded-2xl p-5">
        <h2 className="sr-only" id="member-filters-heading">
          Filter members
        </h2>
        <LiveFilterForm
          key={organizationId}
          aria-labelledby="member-filters-heading"
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          <input name="organization" type="hidden" value={organizationId} />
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
            <Link data-clear-filters
              className={LINK_CLASS}
              href={memberListHref(organizationId)}
            >
              Clear filters
            </Link>
          </div>
        </LiveFilterForm>
      </Card>

      <Suspense fallback={<ListRowsSkeleton label="Loading members" />}>
        <MemberRows request={request} organizationId={organizationId} query={query} canCreate={canCreate} filters={filters} offset={offset} />
      </Suspense>
      </CheckoutWorkspace>
    </MembersWorkspace>
  );
}

async function MemberRows({ request, organizationId, query, canCreate, filters, offset }: { request: CustomerApiRequester; organizationId: string; query: URLSearchParams; canCreate: boolean; filters: MemberListFilters; offset: number }) {
  const result = await request<MemberPage>({
    path: `/members?${query.toString()}`,
    organizationId: organizationId,
    validateResponse: memberPageResponseValidator(organizationId, LIMIT, offset),
  });
  if (!result.ok) return <MemberFailure embedded failure={result.failure} />;
  const next = result.data.hasMore && offset <= MAX_OFFSET - LIMIT ? memberListHref(organizationId, { ...filters, offset: String(offset + LIMIT) }) : null;
  const previous = offset > 0 ? memberListHref(organizationId, { ...filters, offset: String(Math.max(0, offset - LIMIT)) }) : null;
  const profileFilters = { ...filters, offset: offset > 0 ? String(offset) : undefined };

  return <>
    {result.data.items.length === 0 ? (
      <EmptyState
        description={
          filters.q || filters.siteId || filters.status
            ? "Change or clear the filters to see other members."
            : canCreate
              ? "Create a member to get started."
              : "Authorized records will appear here when available."
        }
        title={filters.q || filters.siteId || filters.status ? "No matching members" : "No members yet"}
      />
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
                href={memberDetailHref(member.id, organizationId, profileFilters)}
                prefetch={false}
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
        <Link className={PAGE_LINK_CLASS} href={previous} prefetch={false}>
          Previous page
        </Link>
      ) : (
        <span />
      )}
      <span className="text-sm text-muted-foreground">
        Showing {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}
      </span>
      {next ? (
        <Link className={PAGE_LINK_CLASS} href={next} prefetch={false}>
          Next page
        </Link>
      ) : null}
    </nav>
  </>;
}
