import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { getAdminApplication } from "@/lib/api/admin";
import { RejectApplicationForm } from "./_components/reject-form";

export const metadata: Metadata = { title: "Application" };
export const dynamic = "force-dynamic";

export default async function ApplicationDetailPage({
  params,
}: {
  params: Promise<{ applicationId: string }>;
}) {
  const { applicationId } = await params;
  let application;
  try {
    application = await getAdminApplication(applicationId);
  } catch {
    notFound();
  }

  return (
    <section>
      <h1 className="text-3xl font-semibold">Application</h1>
      <dl className="mt-6 grid gap-3 text-sm">
        <div><dt className="text-slate-400">Full name</dt><dd>{application.fullName}</dd></div>
        <div><dt className="text-slate-400">Email</dt><dd>{application.email}</dd></div>
        <div><dt className="text-slate-400">Phone</dt><dd>{application.phone}</dd></div>
        <div><dt className="text-slate-400">Gym</dt><dd>{application.gymName}</dd></div>
        <div><dt className="text-slate-400">Status</dt><dd>{application.status}</dd></div>
        <div><dt className="text-slate-400">Submitted</dt><dd>{application.submittedAt}</dd></div>
        <div><dt className="text-slate-400">Decision version</dt><dd>{application.decisionVersion}</dd></div>
      </dl>
      <div className="mt-6 flex gap-3">
        <button type="button" disabled className="rounded bg-slate-700 px-4 py-2 text-slate-400">
          Approve (unavailable)
        </button>
        <RejectApplicationForm
          applicationId={application.id}
          decisionVersion={application.decisionVersion}
        />
      </div>
    </section>
  );
}
