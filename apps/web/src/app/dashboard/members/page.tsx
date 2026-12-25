import { Pagination } from "@/components/pagination";
import { outlinedLinkClass, workspaceLinkClass } from "@/components/ui/link-styles";
import { NativeSelect } from "@/components/ui/select";
import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { StatusPill } from "@/components/status";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { createMemberAction } from "./actions";
import { AddMemberDialog } from "./_components/add-member-dialog";
import { MemberForm } from "./_components/member-form";
import { MemberFailure } from "./_components/member-state";
import { WorkspaceRefusal, resolveRefusedWorkspace } from "../_components/workspace-refusal";
import { canReadMembers, pageRefusalMessage } from "../_lib/page-access";
import { hasAppliedFilter } from "../_lib/applied-filters";
import { MembersWorkspace } from "./_components/members-workspace";
import { canRegisterAndCollect } from "../deadlines/contracts";
import { checkoutCapabilities } from "../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../deadlines/checkout-workspace";
import { CodeButton } from "../deadlines/checkout-triggers";
import { canCreateMember, canFilterBySite, memberDetailHref, memberListHref, memberPageResponseValidator, memberSiteName, validUuid, type MemberListFilters, type MemberPage } from "./contracts";
import { REGISTER_COLLECT_LABEL } from "./register-contract";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";

export const dynamic = "force-dynamic";
const LIMIT = 25;
const MAX_OFFSET = 100_000;

interface SearchParams extends MemberListFilters {
  afterId?: string | string[];
  organization?: string | string[];
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const request = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, "/dashboard/members", request);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string" || !validUuid(selection.organizationId)) return <MemberFailure failure="validation" />;

  const clearHref = hasAppliedFilter(params) ? memberListHref(selection.organizationId) : undefined;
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
    return <MemberFailure clearHref={clearHref} failure="validation" />;
  }

  const query = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
  if (params.afterId) query.set("afterId", params.afterId);
  if (q) query.set("q", q);
  if (siteId) query.set("siteId", siteId.toLowerCase());
  if (status) query.set("status", status);
  const selectedId = selection.organizationId.toLowerCase();
  const result = await request<MemberPage>({
    path: `/members?${query}`,
    organizationId: selectedId,
    validateResponse: memberPageResponseValidator(selectedId, LIMIT, offset),
    authorizeOrganization: canReadMembers,
  });
  if (!result.ok) {
    if (result.failure === "forbidden") {
      const refused = await resolveRefusedWorkspace(selectedId, request, result);
      if (refused) {
        return <WorkspaceRefusal clearHref={clearHref} organization={refused.organization} workspace={refused.workspace} page="members" title="Membres indisponibles" message={pageRefusalMessage("members", refused.organization)} />;
      }
    }
    return <MemberFailure clearHref={clearHref} failure={result.failure} />;
  }
  const organization = result.organization;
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
    <MembersWorkspace organization={organization} workspace={result.workspace}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization)}>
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
            ? "Cette salle est en lecture seule. Vous pouvez toujours voir les membres que votre accès actuel autorise."
            : "Recherchez et gérez les membres de la salle sélectionnée."
        }
        headingId="members-heading"
        title="Membres"
      />

      {!readOnly && sites.length === 0 ? (
        <p className="rounded-xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground">
          Aucun site n’est accessible pour créer un membre. Vous pouvez toujours voir les membres existants que votre accès autorise.
        </p>
      ) : null}

      <Card className="gap-4 rounded-2xl p-5">
        <h2 className="sr-only" id="member-filters-heading">
          Filtrer les membres
        </h2>
        <LiveFilterForm
          key={organizationId}
          aria-labelledby="member-filters-heading"
          className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
        >
          <input name="organization" type="hidden" value={organizationId} />
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor="member-search">Rechercher des membres</Label>
            <Input
              className="h-11 rounded-lg border-border bg-background px-3 dark:bg-background"
              defaultValue={q}
              id="member-search"
              maxLength={100}
              name="q"
              placeholder="Nom, téléphone ou matricule"
            />
          </div>
          {canFilterBySite(organization) ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="member-site">Site</Label>
              <NativeSelect defaultValue={siteId} id="member-site" name="siteId">
                <option value="">Tous les sites autorisés</option>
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
              <span className="leading-relaxed text-muted-foreground">Aucun choix de site n’est disponible. Les fiches autorisées restent visibles.</span>
            </p>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="member-status">Statut</Label>
            <NativeSelect defaultValue={status} id="member-status" name="status">
              <option value="">Tous les statuts</option>
              <option value="active">Actif</option>
              <option value="inactive">Inactif</option>
            </NativeSelect>
          </div>
          {clearHref ? (
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 sm:col-span-2 lg:col-span-4">
              <Link data-clear-filters className={workspaceLinkClass} href={clearHref} prefetch={false}>
                Réinitialiser
              </Link>
            </div>
          ) : null}
        </LiveFilterForm>
      </Card>

      <MemberRows page={result.data} organization={organization} canCreate={canCreate} filters={filters} offset={offset} />
      </CheckoutWorkspace>
    </MembersWorkspace>
  );
}

function MemberRows({ page, organization, canCreate, filters, offset }: { page: MemberPage; organization: MeContextOrganization; canCreate: boolean; filters: MemberListFilters; offset: number }) {
  const organizationId = organization.id;
  const last = page.items.at(-1);
  const next = last && page.hasMore && offset <= MAX_OFFSET - LIMIT
    ? `${memberListHref(organizationId, { ...filters, offset: String(offset + LIMIT) })}&afterId=${encodeURIComponent(last.id)}`
    : null;
  const previous = offset > 0 ? memberListHref(organizationId, { ...filters, offset: String(Math.max(0, offset - LIMIT)) }) : null;
  const profileFilters = { ...filters, offset: offset > 0 ? String(offset) : undefined };

  return <>
    {page.items.length === 0 ? (
      <EmptyState
        description={
          filters.q || filters.siteId || filters.status
            ? "Modifiez ou réinitialisez les filtres pour voir d’autres membres."
            : canCreate
              ? "Créez un membre pour commencer."
              : "Les fiches autorisées apparaîtront ici."
        }
        title={filters.q || filters.siteId || filters.status ? "Aucun membre ne correspond" : "Aucun membre pour le moment"}
      />
    ) : (
      <Card className="gap-0 overflow-hidden rounded-2xl p-0">
        <ul className="divide-y divide-border">
          {page.items.map((member) => (
            <li
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3 px-5 py-4"
              key={member.id}
            >
              <div className="min-w-0">
                <p className="break-words">
                  <span className="font-medium">
                    {member.firstName} {member.lastName}
                  </span>
                  {member.memberNumber ? (
                    <>
                      {" "}
                      <span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">{member.memberNumber}</span>
                    </>
                  ) : null}
                </p>
                <p className="mt-1 text-sm break-words text-muted-foreground">
                  {member.phone ?? "Sans téléphone"} · {memberSiteName(organization, member.siteId)}
                </p>
              </div>
              <div className="flex items-center gap-4">
                <StatusPill
                  label={member.status === "active" ? "Actif" : "Inactif"}
                  tone={member.status === "active" ? "positive" : "neutral"}
                />
                <Link
                  className={workspaceLinkClass}
                  href={memberDetailHref(member.id, organizationId, profileFilters)}
                  prefetch={false}
                >
                  Voir le membre
                </Link>
              </div>
            </li>
          ))}
        </ul>
      </Card>
    )}

    <Pagination label="Pages des membres" previous={previous} next={next}>
      Résultats {offset + (page.items.length ? 1 : 0)}–{offset + page.items.length}
    </Pagination>
  </>;
}
