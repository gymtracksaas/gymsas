import { outlinedLinkClass } from "@/components/ui/link-styles";
import { cache, Suspense } from "react";

import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";
import {
  adminLifecycleCommands,
  canRequestAdminActivation,
  describeAdminOwnerState,
  describeAdminSetupState,
  describeAdminSiteState,
  formatAdminTimestamp,
  loadAdminOrganizationWorkspace,
} from "@/lib/api/admin";
import { LifecycleCommandForm, UpdateOrganizationForm } from "./_components/organization-forms";
import { RevokeOwnerInvitationForm } from "./_components/revoke-owner-invitation-form";
import { CreateSiteForm, UpdateSiteForm } from "./_components/site-forms";
import { LifecycleStatusBadge, ReadinessBadge } from "../../_components/admin-badge";
import { preparedImportHref } from "../_components/organization-directory.ts";
import { SectionNav } from "./_components/section-nav";
import { FirstOwnerForm } from "./_components/first-owner-form";
import { getFirstOwner } from "./_components/first-owner-data";
import { SubscriptionDetails } from "./_components/subscription-section";
import { WORKSPACE_SECTIONS } from "./_components/workspace-sections";

/**
 * Organization detail — the Admin Lite onboarding workspace (GYM-32, B8).
 *
 * Everything here is a thin presentation of what the API reports. The NestJS
 * service layer remains the authoritative business boundary: slug immutability,
 * the single-site/Owner readiness rule, the exactly-one-active-Owner rule and
 * the legal lifecycle transitions are all re-checked server-side. This page
 * only uses those facts to avoid offering a command that would be rejected.
 */
export const dynamic = "force-dynamic";

/**
 * One workspace load per request, shared by `generateMetadata` and the page.
 *
 * The loader fans out to several Admin sub-resources, so calling it twice would
 * double every request this page makes. `cache()` is React's per-request
 * memoisation, so both callers get the same result object from a single fetch.
 * The loader itself is untouched: this wraps it, it does not re-implement it.
 */
const loadWorkspace = cache(loadAdminOrganizationWorkspace);
const requestTime = cache(() => new Date());

/**
 * The organization name, as the page and tab title.
 *
 * The page previously set no title of its own, which meant it inherited
 * "Organizations" from the list — so two open Admin tabs were titled
 * identically and neither said which gym was open. The name is already the `h1`
 * a few lines further down; this only repeats it where the browser looks.
 *
 * The title stays *relative*, so the layout's template still appends
 * "· Platform Admin" and this page keeps the same product suffix as its
 * neighbours. It is never built by concatenating a suffix here.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}): Promise<{ title: string }> {
  const { organizationId } = await params;
  const state = await loadWorkspace(organizationId);
  if (state.kind !== "loaded") return { title: "Organization" };
  return { title: state.workspace.organization.name };
}

/**
 * Anchor target styling: `scroll-mt` keeps a jumped-to heading clear of any
 * sticky chrome, so an in-page link never hides the thing it links to.
 */
const sectionClass =
  "scroll-mt-24 rounded-2xl border border-border bg-card p-5 sm:p-6";

/** One heading treatment, so the four sections read as one workspace. */
const sectionHeadingClass = "text-xl font-semibold tracking-tight";

/** One supporting sentence under a section heading. */
const sectionLeadClass = "mt-2 text-sm leading-relaxed text-muted-foreground";

/** One dividing rule between a section's contents and its trailing controls. */
const dividerClass = "mt-5 border-t border-border/80 pt-5";

/** One micro-label for the controls nested inside a section. */
const subheadingClass =
  "text-xs font-medium text-muted-foreground";

function UnavailableState({ message }: { message: string }) {
  return (
    <section
      role="alert"
      className="rounded-2xl border border-warning-border bg-card p-6 sm:p-8"
    >
      <h1 className="text-xl font-semibold tracking-tight">
        Organization data could not be loaded
      </h1>
      <p className="mt-3 leading-relaxed text-foreground/80">
        Gymtrack did not return the Admin organization data, so no result is
        being shown.
      </p>
      <p className="mt-3 text-sm text-muted-foreground">{message}</p>
      <Link
        className={`${outlinedLinkClass} mt-6 gap-2`}
        href="/admin/organizations"
        prefetch={false}
      >
        <span aria-hidden="true">←</span>
        Return to organizations
      </Link>
    </section>
  );
}

async function FirstOwner({ organizationId, eligible }: { organizationId: string; eligible: boolean }) {
  const initial = await getFirstOwner(organizationId).catch(() => null);
  if (!initial) {
    return <p role="alert">Owner creation status is unavailable.</p>;
  }
  if (initial.status === "not_started" && !eligible) return null;
  return <FirstOwnerForm organizationId={organizationId} eligible={eligible} initial={initial} />;
}

export default async function OrganizationDetailPage({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}) {
  const { organizationId } = await params;
  const state = await loadWorkspace(organizationId);

  if (state.kind === "unauthenticated") {
    redirect(state.code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
  }
  if (state.kind === "not_found") notFound();
  if (state.kind === "unavailable") {
    return <UnavailableState message={state.message} />;
  }

  const { organization, sites, readiness, invitations, subscription, suspension } = state.workspace;
  const setupState = describeAdminSetupState(readiness);
  const ownerState = describeAdminOwnerState(readiness, invitations);
  const status = organization.status;
  const suspensionDetails = suspension
    ? {
        reason: suspension.reason,
        suspendedAt: formatAdminTimestamp(suspension.suspendedAt),
        suspendedBy: suspension.suspendedBy,
      }
    : null;
  const commands = adminLifecycleCommands(status);
  const { overview, sites: sitesSection, subscription: subscriptionSection, readiness: readinessSection, ownerInvitation: ownerSection } =
    WORKSPACE_SECTIONS;

  return (
    <section>
      <Link
        className="inline-flex items-center gap-2 rounded-lg text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        href="/admin/organizations"
        prefetch={false}
      >
        ← Organizations
      </Link>
      <div className="mt-5 flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <p className="text-sm font-medium text-muted-foreground">
              Organization workspace
            </p>
          </div>
          <h1 className="mt-3 text-balance text-3xl font-semibold tracking-tight">
            {organization.name}
          </h1>
          <p className="mt-2 text-foreground/80">
            <span className="font-mono">{organization.slug}</span>{" "}
            · {describeAdminSiteState(sites.length)} · {ownerState.label}
          </p>
          <Link className={`${outlinedLinkClass} mt-4`} href={preparedImportHref(organization.id)} prefetch={false}>
            Prepared import
          </Link>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <p className="text-xs font-medium text-muted-foreground">
            Lifecycle status
          </p>
          <p className="mt-2">
            <LifecycleStatusBadge status={status} />
          </p>
        </div>
      </div>

      <SectionNav />

      <div className="mt-8 grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(300px,0.8fr)]">
        <div className="min-w-0 space-y-6">
          <section
            aria-labelledby={overview.headingId}
            className={sectionClass}
            id={overview.id}
          >
            <h2 className={sectionHeadingClass} id={overview.headingId}>
              Organization details
            </h2>
            <p className={sectionLeadClass}>
              Slug <span className="font-mono">{organization.slug}</span> is fixed
              after creation, and lifecycle status only changes through the
              commands in Setup readiness.
            </p>
            <div className={dividerClass}>
              <UpdateOrganizationForm organization={organization} />
            </div>
          </section>

          <section
            aria-labelledby={sitesSection.headingId}
            className={sectionClass}
            id={sitesSection.id}
          >
            <h2 className={sectionHeadingClass} id={sitesSection.headingId}>
              Sites
            </h2>
            <p className={sectionLeadClass}>
              {describeAdminSiteState(sites.length)} configured. At least one is
              required before activation.
            </p>
            {sites.length > 0 ? (
              <ul className="mt-5 space-y-3">
                {sites.map((site) => (
                  <li
                    key={site.id}
                    className="rounded-xl border border-border bg-background/60 p-4 transition-colors hover:border-border"
                  >
                    <UpdateSiteForm
                      organizationId={organization.id}
                      site={site}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-5 rounded-xl border border-dashed border-border bg-background/30 px-4 py-6 text-sm text-muted-foreground">
                No sites yet. Add at least one before activating.
              </p>
            )}
            <div className={dividerClass}>
              <h3 className={subheadingClass}>Add a site</h3>
              <div className="mt-3">
                {status === "provisioning" ? (
                  <p className="rounded-lg border border-border bg-background/40 px-4 py-3 text-sm text-muted-foreground">
                    The Owner must complete first-site onboarding.
                  </p>
                ) : (
                  <CreateSiteForm organizationId={organization.id} defaultTimezone={organization.timezone} />
                )}
              </div>
            </div>
          </section>

          <section
            aria-labelledby={subscriptionSection.headingId}
            className={sectionClass}
            id={subscriptionSection.id}
          >
            <h2 className={sectionHeadingClass} id={subscriptionSection.headingId}>
              GymTrack subscription
            </h2>
            <p className={sectionLeadClass}>
              What this gym pays Gymtrack for. It is separate from the plans the gym sells to its members.
            </p>
            {subscription ? (
              <SubscriptionDetails section={subscription} organizationId={organization.id} organizationName={organization.name} timeZone={organization.timezone}
                now={requestTime()} />
            ) : (
              <p className="mt-5 text-sm" role="alert">Subscription data is unavailable. Reload the page.</p>
            )}
          </section>
        </div>

        <aside className="min-w-0 space-y-6">
          <section
            aria-labelledby={readinessSection.headingId}
            className={sectionClass}
            id={readinessSection.id}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className={sectionHeadingClass} id={readinessSection.headingId}>
                Setup readiness
              </h2>
              <ReadinessBadge ready={setupState.ready} />
            </div>
            <dl className="mt-5 divide-y divide-border/80 text-sm">
              <div className="flex items-baseline justify-between gap-4 py-2.5">
                <dt className="text-muted-foreground">Sites</dt>
                <dd className="font-semibold tabular-nums">{readiness.siteCount}</dd>
              </div>
              <div className="flex items-baseline justify-between gap-4 py-2.5">
                <dt className="text-muted-foreground">Active Owners</dt>
                <dd className="font-semibold tabular-nums">{readiness.activeOwnerCount}</dd>
              </div>
            </dl>
            {setupState.requirements.length > 0 ? (
              <div className="mt-5 rounded-xl border border-warning-border/60 bg-background/40 p-4">
                <h3 className="text-sm font-semibold text-warning-foreground">Required before activation</h3>
                <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-warning-foreground">
                  {setupState.requirements.map((requirement) => (
                    <li key={requirement}>{requirement}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className={`${dividerClass} space-y-3`}>
              {commands.map((command) => (
                <LifecycleCommandForm
                  key={command}
                  organizationId={organization.id}
                  organizationName={organization.name}
                  command={command}
                  status={status}
                  suspension={suspensionDetails}
                  disabled={
                    command === "activate" &&
                    !canRequestAdminActivation(status, readiness)
                  }
                />
              ))}
              {commands.includes("activate") &&
              !canRequestAdminActivation(status, readiness) ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Activation becomes available once every setup requirement is
                  met. Gymtrack re-checks them when you submit.
                </p>
              ) : null}
              {commands.includes("suspend") ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  Suspending restricts operational access. Owners keep
                  reading and can export their data; Managers keep reading
                  what their role allows. Gymtrack keeps the organization
                  data and Owner membership.
                </p>
              ) : null}
            </div>
          </section>

          <section
            aria-labelledby={ownerSection.headingId}
            className={sectionClass}
            id={ownerSection.id}
          >
            <h2 className={sectionHeadingClass} id={ownerSection.headingId}>
              First Owner
            </h2>
            <p className="mt-2 text-sm leading-relaxed text-foreground/80">
              {readiness.activeOwnerCount === 1
                ? "One active Owner membership is set up."
                : readiness.activeOwnerCount > 1
                  ? `${readiness.activeOwnerCount} active Owner memberships are present. Gymtrack requires exactly one before activation.`
                  : "No active Owner membership is set up yet."}
            </p>
            <Suspense fallback={<p role="status">Loading Owner status…</p>}>
              <FirstOwner organizationId={organization.id} eligible={status === "provisioning" && readiness.activeOwnerCount === 0} />
            </Suspense>
            {invitations.length > 0 ? (
              <div className="mt-5 space-y-3">
                <h3 className={subheadingClass}>Pending invitations</h3>
                {invitations.map((invitation) => (
                  <div
                    key={invitation.id}
                    className="rounded-xl border border-border bg-background/60 p-4"
                  >
                    <p className="break-all font-medium">{invitation.targetEmail}</p>
                    <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-xs sm:grid-cols-4">
                      <div className="min-w-0">
                        <dt className="text-muted-foreground">Role</dt>
                        <dd className="mt-0.5 break-words font-medium text-foreground">
                          {invitation.targetRole}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-muted-foreground">Status</dt>
                        <dd className="mt-0.5 font-medium text-foreground">Pending</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-muted-foreground">Created</dt>
                        <dd className="mt-0.5 font-medium text-foreground">
                          {formatAdminTimestamp(invitation.createdAt)}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-muted-foreground">Expires</dt>
                        <dd className="mt-0.5 font-medium text-foreground">
                          {formatAdminTimestamp(invitation.expiresAt)}
                        </dd>
                      </div>
                    </dl>
                    <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                      This list only contains invitations the API still reports as
                      pending; an accepted, revoked or expired invitation is not
                      shown here.
                    </p>
                    <div className="mt-4">
                      <RevokeOwnerInvitationForm
                        organizationId={organization.id}
                        invitationId={invitation.id}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            <div className="mt-5 rounded-xl border border-border bg-background/40 p-4">
              <p className="text-sm leading-relaxed text-muted-foreground">
                New Owner invitations are retired.
                Outstanding legacy invitations remain valid until their existing expiry.
              </p>
            </div>
          </section>
        </aside>
      </div>
    </section>
  );
}
