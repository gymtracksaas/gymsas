import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { loadApplicationDetail } from "./_components/application-detail-load.ts";
import { ApproveApplicationForm } from "./_components/approve-form";
import { RejectApplicationForm } from "./_components/reject-form";
import { RetryProvisioningForm } from "./_components/retry-provisioning-form";
import { ReissueCredentialForm } from "./_components/reissue-credential-form";
import { canRejectApplication, describeApplicationStatus } from "../_components/application-queue.ts";
import { describeAdminProvisioningState } from "../_components/provisioning-state.ts";

export const metadata: Metadata = { title: "Application" };
export const dynamic = "force-dynamic";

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
 */
export default async function ApplicationDetailPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  const load = await loadApplicationDetail(applicationId);

  if (load.kind === "missing") notFound();

  if (load.kind === "denied") {
    return (
      <section>
        <h1 className="text-3xl font-semibold">Application</h1>
        <p
          role="alert"
          className="mt-6 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-rose-200"
        >
          {load.message}
        </p>
      </section>
    );
  }

  if (load.kind === "unavailable") {
    return (
      <section>
        <h1 className="text-3xl font-semibold">Application</h1>
        <p
          role="alert"
          className="mt-6 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-amber-100"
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
      <h1 className="text-3xl font-semibold">Application</h1>
      <dl className="mt-6 grid gap-3 text-sm">
        <div>
          <dt className="text-slate-400">Full name</dt>
          <dd>{application.fullName}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Email</dt>
          <dd>{application.email}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Phone</dt>
          <dd>{application.phone}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Gym</dt>
          <dd>{application.gymName}</dd>
        </div>
        <div>
          <dt className="text-slate-400">State</dt>
          <dd>{describeApplicationStatus(application.status)}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Submitted</dt>
          <dd>{application.submittedAt}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Decision version</dt>
          <dd>{application.decisionVersion}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Decided at</dt>
          <dd>{application.decidedAt ?? "Not decided"}</dd>
        </div>
        <div>
          <dt className="text-slate-400">Decided by</dt>
          <dd>{application.decidedByAuthUserId ?? "Not decided"}</dd>
        </div>
      </dl>

      {provisioning.kind !== "not_started" ? (
        <p className="mt-6 rounded-lg border border-slate-700 bg-slate-900/60 px-4 py-3 text-sm text-slate-200">
          {provisioning.message}
        </p>
      ) : null}

      {credentialDelivery ? (
        <section aria-labelledby="credential-delivery-heading" className="mt-6 space-y-3 rounded-xl border border-slate-800 bg-slate-900/50 p-4">
          <h2 className="font-semibold" id="credential-delivery-heading">Owner credential onboarding</h2>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-slate-400">Delivery state</dt><dd>{credentialDelivery.status}</dd></div>
            <div><dt className="text-slate-400">Generation</dt><dd>{credentialDelivery.generation}</dd></div>
            <div><dt className="text-slate-400">Expires</dt><dd>{new Date(credentialDelivery.expiresAt).toLocaleString()}</dd></div>
            {credentialDelivery.failureCode ? <div><dt className="text-slate-400">Reason</dt><dd>{credentialDelivery.failureCode}</dd></div> : null}
          </dl>
          {credentialDelivery.canReissue ? <ReissueCredentialForm applicationId={application.id} /> : null}
        </section>
      ) : null}

      <div className="mt-6 flex flex-wrap items-start gap-3">
        {decidable ? (
          <>
            <ApproveApplicationForm
              applicationId={application.id}
              decisionVersion={application.decisionVersion}
            />
            <RejectApplicationForm
              applicationId={application.id}
              decisionVersion={application.decisionVersion}
            />
          </>
        ) : (
          <p className="text-sm text-slate-400">
            This application is already decided. Its decision state and audit trail are final.
          </p>
        )}
        {retryable ? <RetryProvisioningForm applicationId={application.id} /> : null}
      </div>
    </section>
  );
}
