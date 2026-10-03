import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { StateCardView } from "@/components/state-card";
import { SectionNote, StatusPill } from "@/components/status";
import { getMeContext } from "@/lib/api/me-context";
import { APP_EYEBROW, serviceProblemState } from "@/lib/ui/presentation";
import { organizationOptions, organizationPickerCopy } from "@/lib/ui/staff-shell";

/**
 * Organization picker. Lists only the organizations from the
 * request-scoped `/v1/me/context` result; selection happens by linking to
 * `/dashboard?organization=<id>`, which the dashboard re-validates.
 *
 * Presentation only: the auth mapping and the redirect for a single
 * organization are unchanged.
 */

/** Certified outage headline; a service problem is never "no organizations". */
const PICKER_SERVICE_PROBLEM_TITLE = "Organizations are temporarily unavailable";

export const dynamic = "force-dynamic";

export default async function SelectOrganizationPage() {
  const result = await getMeContext();

  if (!result.ok) {
    if (result.reason === "unauthenticated") redirect("/login");
    if (result.reason === "forbidden") redirect("/no-access");
    return (
      <AppScreen eyebrow={APP_EYEBROW} width="wide">
        <StateCardView
          headingId="picker-state"
          headingLevel={1}
          state={serviceProblemState("organizations", PICKER_SERVICE_PROBLEM_TITLE)}
        />
      </AppScreen>
    );
  }

  const organizations = result.context.organizations;
  if (organizations.length === 0) redirect("/no-access");
  // A single organization is auto-selected by the dashboard.
  if (organizations.length === 1) redirect("/dashboard");

  const copy = organizationPickerCopy(organizations.length);
  const options = organizationOptions(organizations);

  return (
    <AppScreen eyebrow={copy.eyebrow} lead={copy.lead} title={copy.title} width="wide">
      <ul className="grid gap-3 sm:grid-cols-2">
        {options.map((option) => (
          <li key={option.id}>
            <Link
              className="flex h-full flex-col rounded-2xl border border-slate-800 bg-slate-900 p-5 transition hover:border-emerald-700 hover:bg-slate-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-950"
              href={option.href}
            >
              <span className="break-words text-base font-semibold text-white">{option.name}</span>
              <span className="mt-3 flex flex-wrap items-center gap-2">
                <StatusPill label={option.role.label} tone={option.role.tone} />
                <StatusPill label={option.lifecycle.label} tone={option.lifecycle.tone} />
              </span>
              <span className="mt-3 text-sm text-slate-300">{option.siteSummary}</span>
              <span className="mt-4 text-sm font-semibold text-emerald-300">
                Open {option.name}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <SectionNote>
        Organization switching stays available from any organization&apos;s header.
      </SectionNote>
      <div className="mt-6">
        <ActionLink emphasis="secondary" href="/">
          Back to home
        </ActionLink>
      </div>
    </AppScreen>
  );
}