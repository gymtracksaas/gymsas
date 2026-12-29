import { formatSiteDateTime, MOROCCO_TIME_ZONE } from "@/lib/format";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";

import { AdminBadge } from "../../_components/admin-badge";
import type { AdminBadgeTone } from "../../_components/admin-badge-tone";
import { loadApplicationDetail } from "./_components/application-detail-load.ts";
import { ApproveApplicationForm } from "./_components/approve-form";
import { RejectApplicationForm } from "./_components/reject-form";
import { RetryProvisioningForm } from "./_components/retry-provisioning-form";
import { ReissueCredentialForm } from "./_components/reissue-credential-form";
import {
  canRejectApplication,
  describeApplicationStatus,
  type ApplicationStatus,
} from "../_components/application-queue.ts";
import {
  describeAdminProvisioningState,
  type AdminProvisioningPresentation,
} from "../_components/provisioning-state.ts";

export const metadata: Metadata = { title: "Application" };
export const dynamic = "force-dynamic";

/** One focus treatment for every control on the screen. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** The dark card surface the whole Admin segment uses. */
const PANEL = "rounded-2xl border border-border bg-card";

/** One micro-label for a card's contents. */
const CARD_LABEL =
  "text-xs font-medium text-muted-foreground";

/** One field label and its value inside a definition list. */
const FIELD_LABEL = "text-xs font-medium text-muted-foreground";
const FIELD_VALUE = "mt-1 text-sm text-foreground";

/** The tone repeats the visible state word; it is never the only signal. */
const STATUS_TONE: Readonly<Record<ApplicationStatus, AdminBadgeTone>> = {
  pending: "caution",
  rejected: "critical",
  approved: "positive",
};

type StartedProvisioning = Exclude<
  AdminProvisioningPresentation,
  { kind: "not_started" }
>;

/** The persisted provisioning state, in the same words the API already chose. */
const PROVISIONING_LABEL: Readonly<Record<StartedProvisioning["kind"], string>> = {
  in_progress: "In progress",
  stalled: "Stalled",
  failed: "Failed",
  reconciliation_required: "Needs reconciliation",
  held: "On hold",
  complete: "Complete",
};

/** Tone per persisted state; `failed` is refined below by its retry flag. */
const PROVISIONING_TONE: Readonly<
  Record<Exclude<StartedProvisioning["kind"], "failed">, AdminBadgeTone>
> = {
  in_progress: "neutral",
  stalled: "caution",
  reconciliation_required: "critical",
  held: "caution",
  complete: "positive",
};

function provisioningTone(state: StartedProvisioning): AdminBadgeTone {
  if (state.kind === "failed") {
    return state.retryable ? "caution" : "critical";
  }
  return PROVISIONING_TONE[state.kind];
}

/** The way back to the queue, shared by every outcome of this route. */
function BackToApplications() {
  return (
    <Link
      className={`inline-flex items-center gap-2 rounded-lg text-sm font-medium text-muted-foreground transition-colors hover:text-foreground ${FOCUS}`}
      href="/admin/applications"
      prefetch={false}
    >
      <ArrowLeft aria-hidden="true" className="size-4 shrink-0" />
      Applications
    </Link>
  );
}

/**
 * One Book a Demo application (GYM-77, GYM-78).
 *
 * The four states stay apart: a genuinely missing application renders the
 * not-found page, a denied request renders the denial, and a service failure
 * renders an unavailable state. None of them is presented as "not found".
 *
 * The approval control exists only for a pending application, and the
 * provisioning state is rendered from the persisted operation: the page never
 * claims that the gym is active, that the Owner can sign in or that a
 * credential was sent.
 *
 * Presentation only: the three load outcomes still come from the existing
 * loader, the decision branch still comes from `canRejectApplication`, and the
 * provisioning banner and retry still come from the persisted operation. The
 * forms remain the same guarded Server Action callers.
 */
export default async function ApplicationDetailPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  const load = await loadApplicationDetail(applicationId);

  if (load.kind === "unauthenticated") {
    redirect(load.code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
  }

  if (load.kind === "missing") notFound();

  if (load.kind === "denied") {
    return (
      <section>
        <BackToApplications />
        <h1 className="mt-5 text-3xl font-semibold tracking-tight">Application</h1>
        <p
          role="alert"
          className="mt-6 rounded-2xl border border-danger-border bg-danger/40 p-5 text-sm leading-relaxed text-danger-foreground sm:p-6"
        >
          {load.message}
        </p>
      </section>
    );
  }

  if (load.kind === "unavailable") {
    return (
      <section>
        <BackToApplications />
        <h1 className="mt-5 text-3xl font-semibold tracking-tight">Application</h1>
        <p
          role="alert"
          className="mt-6 rounded-2xl border border-warning-border bg-warning/30 p-5 text-sm leading-relaxed text-warning-foreground sm:p-6"
        >
          {load.message}
        </p>
      </section>
    );
  }

  const application = load.application;
  const decidable = canRejectApplication(application.status);
  const provisioning = describeAdminProvisioningState(load.provisioning);
  const retryable =
    (provisioning.kind === "stalled" || provisioning.kind === "failed") &&
    provisioning.retryable;
  const credentialDelivery = load.provisioning?.onboardingDelivery ?? null;

  return (
    <section>
      <BackToApplications />

      <div className="mt-5 flex flex-wrap items-start justify-between gap-6">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <p className="text-sm font-medium text-muted-foreground">
              Application review
            </p>
          </div>
          <h1 className="mt-3 text-balance text-3xl font-semibold tracking-tight">
            Application
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
            Free trial request from{" "}
            <span className="font-medium text-foreground">{application.fullName}</span>.
          </p>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <p className={CARD_LABEL}>State</p>
          <p className="mt-2">
            <AdminBadge tone={STATUS_TONE[application.status]}>
              {describeApplicationStatus(application.status)}
            </AdminBadge>
          </p>
        </div>
      </div>

      {application.similar?.length ? (
        <aside className={`${PANEL} mt-6 p-5 text-sm`}>
          <h2 className={CARD_LABEL}>Possible matches</h2>
          <p>Review these before deciding. Approval is still available.</p>
          <ul>{application.similar.map((match) => (
            <li className="break-words" key={`${match.kind}-${match.id}-${match.field}`}>
              {match.kind} · {match.label} · matching {match.field}
            </li>
          ))}</ul>
        </aside>
      ) : null}
      <section aria-labelledby="application-details-heading" className={`${PANEL} mt-6`}>
        <div className="border-b border-border px-5 py-4 sm:px-6">
          <h2 className={CARD_LABEL} id="application-details-heading">
            Application details
          </h2>
        </div>
        <dl className="grid gap-x-8 gap-y-6 p-5 text-sm sm:grid-cols-2 sm:p-6 lg:grid-cols-3">
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Full name</dt>
            <dd className={`${FIELD_VALUE} font-semibold text-foreground`}>
              {application.fullName}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Email</dt>
            <dd className={`${FIELD_VALUE} break-all`}>{application.email}</dd>
          </div>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Phone</dt>
            <dd className={`${FIELD_VALUE} font-mono`}>{application.phone}</dd>
          </div>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Gym</dt>
            <dd className={FIELD_VALUE}>{application.gymName}</dd>
          </div>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>State</dt>
            <dd className={FIELD_VALUE}>{describeApplicationStatus(application.status)}</dd>
          </div>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Submitted</dt>
            <dd className={`${FIELD_VALUE} font-mono`}>{application.submittedAt}</dd>
          </div>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Decision version</dt>
            <dd className={`${FIELD_VALUE} font-mono tabular-nums`}>
              {application.decisionVersion}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Decided at</dt>
            <dd className={`${FIELD_VALUE} font-mono`}>{application.decidedAt ?? "Not decided"}</dd>
          </div>
          <div className="min-w-0">
            <dt className={FIELD_LABEL}>Decided by</dt>
            <dd className={`${FIELD_VALUE} break-all font-mono`}>
              {application.decidedByAuthUserId ?? "Not decided"}
            </dd>
          </div>
        </dl>
      </section>

      {provisioning.kind !== "not_started" ? (
        <section
          aria-labelledby="provisioning-heading"
          className={`${PANEL} mt-6 p-5 sm:p-6`}
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold tracking-tight" id="provisioning-heading">
              Provisioning
            </h2>
            <AdminBadge tone={provisioningTone(provisioning)}>
              {PROVISIONING_LABEL[provisioning.kind]}
            </AdminBadge>
          </div>
          <p className="mt-3 text-sm leading-relaxed text-foreground">
            {provisioning.message}
          </p>
          {retryable ? (
            <div className="mt-5 border-t border-border/80 pt-5">
              <RetryProvisioningForm applicationId={application.id} />
            </div>
          ) : null}
        </section>
      ) : null}

      {credentialDelivery ? (
        <section
          aria-labelledby="credential-delivery-heading"
          className={`${PANEL} mt-6 p-5 sm:p-6`}
        >
          <h2 className="text-lg font-semibold tracking-tight" id="credential-delivery-heading">
            Owner credential onboarding
          </h2>
          <dl className="mt-5 grid gap-x-8 gap-y-5 text-sm sm:grid-cols-2">
            <div className="min-w-0">
              <dt className={FIELD_LABEL}>Delivery state</dt>
              <dd className={FIELD_VALUE}>{credentialDelivery.status}</dd>
            </div>
            <div className="min-w-0">
              <dt className={FIELD_LABEL}>Generation</dt>
              <dd className={`${FIELD_VALUE} font-mono tabular-nums`}>
                {credentialDelivery.generation}
              </dd>
            </div>
            <div className="min-w-0">
              <dt className={FIELD_LABEL}>Expires</dt>
              <dd className={FIELD_VALUE}>
                {formatSiteDateTime(credentialDelivery.expiresAt, MOROCCO_TIME_ZONE, "en-GB")}
              </dd>
            </div>
            {credentialDelivery.failureCode ? (
              <div className="min-w-0">
                <dt className={FIELD_LABEL}>Reason</dt>
                <dd className={FIELD_VALUE}>{credentialDelivery.failureCode}</dd>
              </div>
            ) : null}
          </dl>
          {credentialDelivery.canReissue ? (
            <div className="mt-5 border-t border-border/80 pt-5">
              <ReissueCredentialForm applicationId={application.id} />
            </div>
          ) : null}
        </section>
      ) : null}

      <section aria-labelledby="decision-heading" className={`${PANEL} mt-6 p-5 sm:p-6`}>
        <h2 className="text-lg font-semibold tracking-tight" id="decision-heading">
          Decision
        </h2>
        {decidable ? (
          <div className="mt-5 flex flex-wrap items-start gap-3">
            <ApproveApplicationForm
              applicationId={application.id}
              decisionVersion={application.decisionVersion}
            />
            <RejectApplicationForm
              applicationId={application.id}
              decisionVersion={application.decisionVersion}
            />
          </div>
        ) : (
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
            This application is already decided. Its decision state and audit trail are final.
          </p>
        )}
      </section>
    </section>
  );
}
