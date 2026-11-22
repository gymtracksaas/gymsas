import { LiveFilterForm } from "@/app/dashboard/_components/live-filter-form";
import type { ReactNode } from "react";
import { FormCancelLink, FormDialogBody } from "@/app/dashboard/_components/dashboard-form-dialog";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { getMeContext } from "@/lib/api/me-context";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { WorkspaceShell } from "../../_components/workspace-shell";
import { MembershipFailure } from "../_components/membership-state";
import { MembershipForm } from "../_components/membership-form";
import { PrefilledMembership } from "../_components/prefilled-membership";
import { createMembershipAction } from "../actions";
import { canCreateMembership, validateMemberPage, validatePlanPage } from "../contracts";
import { searchId, searchText, workspaceHref, type SearchValues } from "../navigation";
import { selectedOrganization } from "../workspace";

const LIMIT = 100;
const PATH = "/dashboard/memberships/new";

const FIELD =
  "h-11 w-full rounded-lg border border-border bg-background px-3 text-base text-foreground focus:border-primary focus:outline-none focus-visible:ring-3 focus-visible:ring-ring/50 sm:text-sm";
const WORKSPACE_LINK =
  "inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

interface CreationFilters { memberId: string; siteId: string; memberQ: string; planQ: string }

function creationFilters(params: SearchValues): CreationFilters {
  const memberId = searchId(params.memberId);
  if (params.memberId !== undefined && !memberId) throw new Error("Missing member");
  return { memberId, siteId: searchId(params.siteId), memberQ: searchText(params.memberQ), planQ: searchText(params.planQ) };
}

export async function NewMembershipScreen({ searchParams, inDialog = false }: { searchParams: Promise<SearchValues>; inDialog?: boolean }) {
  const params = await searchParams;
  const selected = await selectedOrganization(params.organization, PATH);
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  if (typeof organizationId !== "string") return <MembershipFailure failure="validation" />;
  let filters: CreationFilters;
  try { filters = creationFilters(params); }
  catch { return <MembershipFailure failure="validation" />; }
  if (filters.memberId) return <PrefilledMembership organizationId={organizationId.toLowerCase()} {...filters} inDialog={inDialog} />;
  return <StandardCreation organizationId={organizationId.toLowerCase()} filters={filters} inDialog={inDialog} />;
}

/**
 * Page chrome for the creation screen. Rendered only after the caller has a
 * verified organization from live context; presentation only.
 */
function CreationWorkspace({ organization, organizationId, children, inDialog }: {
  organization: MeContextOrganization; organizationId: string; children: ReactNode; inDialog: boolean;
}) {
  const FormWorkspace = inDialog ? FormDialogBody : WorkspaceShell;
  return <FormWorkspace
    organization={organization}
    trail={[{ label: "Memberships", href: workspaceHref("/dashboard/memberships", organizationId) }, { label: "Create membership" }]}
  >
    <section aria-labelledby="membership-creation-heading" className="flex flex-col gap-3">
      <p className="text-xs font-semibold tracking-[0.2em] text-primary uppercase">{DASHBOARD_EYEBROW}</p>
      <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="membership-creation-heading">Create membership</h1>
    </section>
    {children}
  </FormWorkspace>;
}

async function StandardCreation({ organizationId, filters, inDialog }: { organizationId: string; filters: CreationFilters; inDialog: boolean }) {
  // The capability is known from live context before any domain fetch, so an
  // unsupported write surface is refused without issuing a request the API
  // would deny. A custom role needs the live memberships.create grant plus the
  // read co-grants the API requires for the same operation.
  const context = await getMeContext();
  if (!context.ok) {
    return <MembershipFailure failure={context.reason === "unauthenticated" ? "unauthenticated" : context.reason === "forbidden" ? "forbidden" : "unavailable"} />;
  }
  const contextOrganization = context.context.organizations.find((item) => item.id.toLowerCase() === organizationId);
  if (!contextOrganization) return <MembershipFailure failure="forbidden" />;
  if (!canCreateMembership(contextOrganization)) {
    return <CreationWorkspace inDialog={inDialog} organization={contextOrganization} organizationId={organizationId}><p className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground">{contextOrganization.status !== "active" ? `This organization is read-only while it is in the ${contextOrganization.status} state.` : contextOrganization.role === "custom" ? "This role does not include membership creation." : "No active authorized site is available for membership creation."}</p></CreationWorkspace>;
  }

  const membersQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", status: "active" });
  if (filters.siteId) membersQuery.set("siteId", filters.siteId);
  if (filters.memberQ) membersQuery.set("q", filters.memberQ);
  const plansQuery = new URLSearchParams({ limit: String(LIMIT), offset: "0", isActive: "true" });
  if (filters.planQ) plansQuery.set("q", filters.planQ);
  const request = createCustomerApiRequester();
  const [membersResult, plansResult] = await Promise.all([
    request({ path: `/members?${membersQuery}`, organizationId, validateResponse: (value) => validateMemberPage(value, { limit: LIMIT, offset: 0 }),
      authorizeOrganization: (organization) => !filters.siteId || organization.sites.some((site) => site.id.toLowerCase() === filters.siteId) }),
    request({ path: `/membership-plans?${plansQuery}`, organizationId, validateResponse: (value) => validatePlanPage(value, { limit: LIMIT, offset: 0 }) }),
  ]);
  if (!membersResult.ok) return <MembershipFailure failure={membersResult.failure} />;
  if (!plansResult.ok) return <MembershipFailure failure={plansResult.failure} />;
  const wrongMembers = membersResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId || item.status !== "active");
  const wrongPlans = plansResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId || !item.isActive);
  if (wrongMembers || wrongPlans || membersResult.organizationId !== plansResult.organizationId) return <MembershipFailure failure="contract-error" />;
  const organization = membersResult.organization;
  if (organization.status !== "active") return <CreationWorkspace inDialog={inDialog} organization={organization} organizationId={organizationId}><p className="rounded-lg border border-warning-border bg-warning/40 p-4 text-sm text-warning-foreground">This organization is read-only while it is in the {organization.status} state.</p></CreationWorkspace>;
  const members = membersResult.data.items
    .filter((member) => member.siteId.toLowerCase() === filters.siteId)
    .map((member) => ({ id: member.id, name: `${member.firstName} ${member.lastName}` }));
  return <CreationWorkspace inDialog={inDialog} organization={organization} organizationId={organizationId}>
    <ChoiceFilters organization={organization} filters={filters} inDialog={inDialog} />
    <CreationForm organization={organization} siteId={filters.siteId} members={members} plans={plansResult.data.items} />
    <div>
      <FormCancelLink className={WORKSPACE_LINK} href={workspaceHref("/dashboard/memberships", organizationId)}>Back to memberships</FormCancelLink>
    </div>
    {membersResult.data.hasMore || plansResult.data.hasMore ? <p className="text-sm text-muted-foreground">More than 100 records match. Refine the member or plan search to find additional choices.</p> : null}
  </CreationWorkspace>;
}

function ChoiceFilters({ organization, filters, inDialog }: { organization: MeContextOrganization; filters: CreationFilters; inDialog: boolean }) {
  return <LiveFilterForm refreshCurrentPage={!inDialog} className="grid gap-4 rounded-2xl border border-border bg-card p-5 sm:grid-cols-3 sm:p-6">
    <input name="organization" type="hidden" value={organization.id} />
    <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground" htmlFor="membership-create-siteId">Site<select className={FIELD} defaultValue={filters.siteId} id="membership-create-siteId" name="siteId"><option value="">Choose a site</option>{organization.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
    <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground" htmlFor="membership-create-memberQ">Find member<input className={FIELD} defaultValue={filters.memberQ} id="membership-create-memberQ" maxLength={100} name="memberQ" /></label>
    <label className="flex flex-col gap-1.5 text-sm font-medium text-foreground" htmlFor="membership-create-planQ">Find plan<input className={FIELD} defaultValue={filters.planQ} id="membership-create-planQ" maxLength={100} name="planQ" /></label>
  </LiveFilterForm>;
}

function CreationForm({ organization, siteId, members, plans }: {
  organization: MeContextOrganization; siteId: string;
  members: Array<{ id: string; name: string }>;
  plans: Array<{ id: string; name: string; price: string; currency: string; isActive: boolean }>;
}) {
  const site = organization.sites.find((entry) => entry.id.toLowerCase() === siteId);
  if (!site) return <p className="rounded-2xl border border-border bg-card p-5 text-sm text-muted-foreground">Choose a site to see its members.</p>;
  return <section className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5 sm:p-7">
    <p className="text-sm text-muted-foreground">Choose the start and end dates for this membership.</p>
    {!members.length ? <p className="text-sm text-muted-foreground">No matching active members. Use the member search above to find a record.</p> : null}
    {!plans.length ? <p className="text-sm text-muted-foreground">No matching active plans. Use the plan search above to find a record.</p> : null}
    {members.length > 0 && plans.length > 0 ? <MembershipForm action={createMembershipAction} organizationId={organization.id} siteId={site.id} sites={organization.sites} members={members} plans={plans} /> : null}
  </section>;
}
