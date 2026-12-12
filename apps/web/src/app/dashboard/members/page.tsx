import { Pagination } from "@/components/pagination";
import { outlinedLinkClass, workspaceLinkClass } from "@/components/ui/link-styles";
import { NativeSelect } from "@/components/ui/select";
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
import type { MeContextOrganization } from "@/lib/api/me-context";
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
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const MAX_OFFSET = 100_000;

interface SearchParams extends MemberListFilters {
  afterId?: string | string[];
  organization?: string | string[];
}

function canReadMembers(organization: MeContextOrganization): boolean {
  return organization.role === "custom"
    ? customGrantedPermissions(organization).includes("members.read")
    : true;
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, "/dashboard/members", request);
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
      (params.afterId !== undefined && (typeof params.afterId !== "string" || !validUuid(params.afterId))) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > MAX_OFFSET) {
    return <MemberFailure failure="validation" />;
  }

  const query = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
  if (params.afterId) query.set("afterId", params.afterId);
  if (q) query.set("q", q);
  if (siteId) query.set("siteId", siteId.toLowerCase());
  if (status) query.set("status", status);
  const selectedId = selection.organizationId.toLowerCase();
  const list = request<MemberPage>({
    path: `/members?${query}`,
    organizationId: selectedId,
    validateResponse: memberPageResponseValidator(selectedId, LIMIT, offset),
    authorizeOrganization: canReadMembers,
  });
  const context = await request.getContext();
  if (!context.ok) return <MemberFailure failure={context.reason} />;
  const organization = context.context.organizations.find(item => item.id.toLowerCase() === selectedId);
  if (!organization || !canReadMembers(organization)) return <MemberFailure failure="forbidden" />;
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
              <Link className={outlinedLinkClass} href={registerHref} prefetch={false}>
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
              placeholder="Name, phone or member number"
            />
          </div>
          {canFilterBySite(organization) ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="member-site">Site</Label>
              <NativeSelect defaultValue={siteId} id="member-site" name="siteId">
                <option value="">All authorized sites</option>
                {sites.map((site) => (
                  <option key={site.id} value={site.id}>
                    {site.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : (
            <p className="flex flex-col gap-1.5 text-sm">
              <span className="font-medium">Site</span>
              <span className="leading-relaxed text-muted-foreground">No site choices are available in this context. Authorized records remain visible.</span>
            </p>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="member-status">Status</Label>
            <NativeSelect defaultValue={status} id="member-status" name="status">
              <option value="">All statuses</option>
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
            </NativeSelect>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:col-span-2 lg:col-span-4">
            <Link data-clear-filters
              className={workspaceLinkClass}
              href={memberListHref(organizationId)}
              prefetch={false}
            >
              Clear filters
            </Link>
          </div>
        </LiveFilterForm>
      </Card>

      <Suspense fallback={<ListRowsSkeleton label="Loading members" />}>
        <MemberRows list={list} organizationId={organizationId} canCreate={canCreate} filters={filters} offset={offset} />
      </Suspense>
      </CheckoutWorkspace>
    </MembersWorkspace>
  );
}

async function MemberRows({ list, organizationId, canCreate, filters, offset }: { list: Promise<CustomerApiResult<MemberPage>>; organizationId: string; canCreate: boolean; filters: MemberListFilters; offset: number }) {
  const result = await list;
  if (!result.ok) return <MemberFailure embedded failure={result.failure} />;
  const last = result.data.items.at(-1);
  const next = last && result.data.hasMore && offset <= MAX_OFFSET - LIMIT
    ? `${memberListHref(organizationId, { ...filters, offset: String(offset + LIMIT) })}&afterId=${encodeURIComponent(last.id)}`
    : null;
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
                className={workspaceLinkClass}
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

    <Pagination label="Member pages" previous={previous} next={next}>
      Showing {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}
    </Pagination>
  </>;
}
