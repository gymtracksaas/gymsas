import type { Metadata } from "next";
import Link from "next/link";

import { listAdminApplications, adminApiErrorMessage, isAdminSessionFailure } from "@/lib/api/admin";
import type { AdminApplication } from "@/lib/api/admin";

export const metadata: Metadata = { title: "Applications" };
export const dynamic = "force-dynamic";

export default async function ApplicationsPage() {
  let applications: AdminApplication[] | null = null;
  let message: string | null = null;
  try {
    applications = await listAdminApplications("pending", 50, 0);
  } catch (error) {
    message = adminApiErrorMessage(error);
    if (isAdminSessionFailure(error)) {
      // handled by layout normally; keep message
    }
  }

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-widest text-emerald-400">
            Admin review
          </p>
          <h1 className="mt-2 text-3xl font-semibold">Applications</h1>
          <p className="mt-2 text-slate-300">
            Review Book a Demo requests. Approve is unavailable until provisioning is implemented.
          </p>
        </div>
      </div>

      {message ? (
        <p className="mt-6 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-rose-200">
          {message}
        </p>
      ) : null}

      {applications && applications.length === 0 ? (
        <p className="mt-6 text-slate-300">No pending applications.</p>
      ) : null}

      {applications && applications.length > 0 ? (
        <div className="mt-6 overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="text-slate-300">
              <tr>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2">Email</th>
                <th className="px-3 py-2">Phone</th>
                <th className="px-3 py-2">Gym</th>
                <th className="px-3 py-2">Submitted</th>
                <th className="px-3 py-2">Status</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {applications.map((application) => (
                <tr key={application.id} className="border-t border-slate-800">
                  <td className="px-3 py-2">{application.fullName}</td>
                  <td className="px-3 py-2">{application.email}</td>
                  <td className="px-3 py-2">{application.phone}</td>
                  <td className="px-3 py-2">{application.gymName}</td>
                  <td className="px-3 py-2">{application.submittedAt}</td>
                  <td className="px-3 py-2">{application.status}</td>
                  <td className="px-3 py-2">
                    <Link href={`/admin/applications/${application.id}`}>Review</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}
