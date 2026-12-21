import { createHash } from "node:crypto";
import { cookies } from "next/headers";
import type { MeContextOrganization, SelectedWorkspace } from "@/lib/api/me-context";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink, actionClass } from "@/components/actions";
import { EmptyState } from "@/components/empty-state";
import { Card } from "@/components/ui/card";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { validatePlanPage } from "../../memberships/contracts";
import { canCollectCash, canRegisterAndCollect } from "../../deadlines/contracts";
import { checkoutCapabilities } from "../../deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "../../deadlines/checkout-workspace";
import { RegisterCollectWorkspace } from "../_components/register-collect-workspace";
import { PendingRegistrationReceipt } from "../_components/pending-registration-receipt";
import { MemberFailure } from "../_components/member-state";
import { MembersWorkspace } from "../_components/members-workspace";
import { REGISTER_COLLECT_LABEL } from "../register-contract";
import { selectedOrganization } from "@/app/dashboard/_lib/selected-organization";

export const dynamic = "force-dynamic";

const PLAN_LIMIT = 100;
const PATH = "/dashboard/members/register";

export default async function RegisterCollectPage({ searchParams }: { searchParams: Promise<{ organization?: string | string[] }> }) {
  const params = await searchParams;
  const requester = createCustomerApiRequester();
  const selection = await selectedOrganization(params.organization, PATH, requester);
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <MemberFailure failure="validation" />;
  const organizationId = selection.organizationId;

  const plansFetchedAt = Date.now();
  const plansResult = await requester({
    path: `/membership-plans?limit=${PLAN_LIMIT}&offset=0&isActive=true`,
    organizationId,
    validateResponse: (value) => validatePlanPage(value, { limit: PLAN_LIMIT, offset: 0 }),
  });
  let organization: MeContextOrganization;
  let workspace: SelectedWorkspace | undefined;
  if (plansResult.ok) {
    organization = plansResult.organization;
    workspace = plansResult.workspace;
  }
  else if (plansResult.failure === "unauthenticated") redirect("/login");
  else if (plansResult.failure !== "forbidden") return <MemberFailure failure={plansResult.failure} />;
  else {
    const result = await requester.getContext();
    if (!result.ok) {
      if (result.reason === "unauthenticated") redirect("/login");
      if (result.reason === "forbidden") redirect("/no-access");
      return <MemberFailure failure="unavailable" />;
    }
    const contextOrganization = result.context.organizations.find((item) => item.id.toLowerCase() === organizationId.toLowerCase());
    if (!contextOrganization) return <MemberFailure failure="forbidden" />;
    organization = contextOrganization;
    workspace = {
      user: result.context.user,
      organization: contextOrganization,
      organizationCount: result.context.organizations.length,
      platformAdmin: result.context.platformAdmin,
    };
  }

  const listHref = `/dashboard/members?organization=${encodeURIComponent(organization.id)}`;
  const trail = [{ label: "Members", href: listHref }, { label: REGISTER_COLLECT_LABEL }];

  if (!canRegisterAndCollect(organization)) {
    const reason = organization.status !== "active"
      ? "This organization is read-only while it is not active."
      : !canCollectCash(organization)
        ? "Your role does not include cash collection. Ask the gym owner to check your role permissions."
        : organization.role === "custom"
          ? "This role does not include member registration with cash collection. Ask the gym owner to check your role permissions."
          : "No active authorized site is available for registration. Ask the gym owner to check your site access.";
    return (
      <MembersWorkspace organization={organization} workspace={workspace} trail={trail}>
        <section aria-labelledby="register-state-heading" className="flex flex-col gap-3">
          <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="register-state-heading">
            Registration is unavailable
          </h1>
          <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">{reason}</p>
        </section>
        <Card className="gap-4 rounded-2xl p-5">
          <div className="flex flex-wrap gap-3">
            <ActionLink emphasis="secondary" href={listHref}>Back to Members</ActionLink>
            <ActionLink emphasis="secondary" href="/dashboard">Back to dashboard</ActionLink>
          </div>
        </Card>
      </MembersWorkspace>
    );
  }

  if (!plansResult.ok) return <MemberFailure failure={plansResult.failure} />;
  if (plansResult.data.items.some((item) => item.organizationId.toLowerCase() !== organizationId.toLowerCase() || !item.isActive)) {
    return <MemberFailure failure="contract-error" />;
  }

  const attemptScope = createHash("sha256")
    .update(JSON.stringify([plansResult.workspace!.user.id, organization.id]))
    .digest("hex");
  const recovery = <PendingRegistrationReceipt key={attemptScope} attemptScope={attemptScope} organizationId={organization.id} sites={organization.sites} />;

  if (plansResult.data.items.length === 0) {
    const isOwner = organization.role === "owner";
    return (
      <MembersWorkspace organization={organization} workspace={workspace} trail={trail}>
        <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl">
          Register a member &amp; collect cash
        </h1>
        {recovery}
        <EmptyState
          title="No active membership plans"
          description={isOwner
            ? "Add or reactivate a plan before registering a member with cash."
            : "Ask an owner to add or reactivate a plan before registering a member with cash."}
          action={(
            <>
              {isOwner ? (
                <Link
                  className={actionClass("primary")}
                  href={`/dashboard/plans?organization=${encodeURIComponent(organization.id)}`}
                  prefetch={false}
                >
                  Go to Plans
                </Link>
              ) : null}
              <ActionLink emphasis="secondary" href={listHref}>Back to Members</ActionLink>
            </>
          )}
        />
      </MembersWorkspace>
    );
  }

  return (
    <MembersWorkspace organization={organization} workspace={workspace} trail={trail}>
      <CheckoutWorkspace capabilities={checkoutCapabilities(organization, "en")}>
      <section aria-labelledby="register-heading" className="flex flex-col gap-3">
        <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="register-heading">
          Register a member &amp; collect cash
        </h1>
        <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
          One screen: member details, plan and cash confirmation. The receipt summary appears after confirmation.
        </p>
      </section>

      <Card className="max-w-2xl gap-4 rounded-2xl p-5 sm:p-7">
        <RegisterCollectWorkspace
          key={attemptScope}
          attemptScope={attemptScope}
          cashPinRequired={organization.cashPinRequired}
          hasCashPin={organization.hasCashPin}
          listHref={listHref}
          organizationId={organization.id}
          plans={plansResult.data.items.map(({ id, name, price, durationMonths }) => ({ id, name, price, durationMonths }))}
          plansFetchedAt={plansFetchedAt}
          sessionRevision={(await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null}
          sites={organization.sites.map(({ id, name, timezone }) => ({ id, name, timezone }))}
        />
        <div>
          <Link
            className="inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
            href={listHref}
            prefetch={false}
          >
            Cancel
          </Link>
        </div>
      </Card>
      </CheckoutWorkspace>
    </MembersWorkspace>
  );
}
