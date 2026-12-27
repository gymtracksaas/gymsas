import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { ChevronRight } from "lucide-react";

import { ActionLink } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { PersonalProfileDialog } from "@/components/personal-profile-dialog";
import { ProfileSession } from "@/components/profile-session";
import { StateCardView } from "@/components/state-card";
import { Button } from "@/components/ui/button";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { SectionNote, StatusPill } from "@/components/status";
import {
  getWorkspaceBootstrap,
  isSessionInvalidated,
  SESSION_INVALIDATED_REAUTH_PATH,
} from "@/lib/api/workspace-bootstrap";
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
const PICKER_SERVICE_PROBLEM_TITLE = "Organisations temporairement indisponibles";

export const dynamic = "force-dynamic";

export default async function SelectOrganizationPage() {
  const result = await getWorkspaceBootstrap();

  if (isSessionInvalidated(result)) redirect(SESSION_INVALIDATED_REAUTH_PATH);
  if (result.kind === "credential_required") redirect("/start");
  if (result.kind === "first_site_required") redirect("/onboarding/first-site");
  if (result.kind !== "ready") {
    if (result.kind === "unauthenticated") redirect("/login");
    if (result.kind === "denied") redirect("/no-access");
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
  const revision = (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null;

  return (
    <AppScreen eyebrow={copy.eyebrow} lead={copy.lead} title={copy.title} width="wide">
      <ul className="grid gap-3 sm:grid-cols-2">
        {options.map((option) => (
          <li key={option.id}>
            <Link
              className="group flex h-full flex-col rounded-2xl border border-border bg-card p-5 transition-colors hover:border-success-border hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
              href={option.href}
              prefetch={false}
            >
              <span className="flex items-center gap-3">
                <span
                  aria-hidden="true"
                  className="grid size-10 shrink-0 place-items-center rounded-xl border border-primary/20 bg-primary/10 text-sm font-semibold text-primary uppercase"
                >
                  {option.name.trim().charAt(0)}
                </span>
                <span className="min-w-0 text-base font-semibold tracking-tight break-words text-foreground">
                  {option.name}
                </span>
              </span>
              <span className="mt-3 flex flex-wrap items-center gap-2">
                <StatusPill label={option.role.label} tone={option.role.tone} />
                <StatusPill label={option.lifecycle.label} tone={option.lifecycle.tone} />
              </span>
              <span className="mt-3 text-sm leading-relaxed text-foreground/80">
                {option.siteSummary}
              </span>
              <span className="mt-auto flex items-center justify-between gap-3 pt-4">
                <span className="text-sm font-semibold text-primary">Ouvrir {option.name}</span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-4 shrink-0 text-primary/60 transition-transform group-hover:translate-x-0.5 group-hover:text-primary"
                />
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <SectionNote>
        Vous pouvez changer d’organisation à tout moment depuis l’en-tête.
      </SectionNote>
      <div className="mt-6">
        <ProfileSession revision={revision}><PersonalProfileDialog email={result.context.user.email ?? "Compte Gymtrack"} photoVersion={result.context.user.photoVersion ?? null}>
          <Button className="mr-3 min-h-11" type="button" variant="outline">Mon profil</Button>
        </PersonalProfileDialog></ProfileSession>
        <ActionLink emphasis="secondary" href="/">
          Retour à l’accueil
        </ActionLink>
      </div>
    </AppScreen>
  );
}
