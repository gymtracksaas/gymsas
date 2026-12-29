import { Button } from "@/components/ui/button";
import Link from "next/link";
import type { ReactNode } from "react";
import { ThemeSwitch } from "@/components/theme-switch";
import { PersonalProfileDialog } from "@/components/personal-profile-dialog";
import { ProfileSessionBoundary } from "@/components/profile-session-boundary";

import { AdminNavigation } from "./admin-navigation";
import { AdminNotificationBell } from "./admin-notification-bell";
import {
  ADMIN_LANDING_PATH,
  LOGOUT_PATH,
  SWITCH_WORKSPACE_PATH,
} from "./admin-shell-model";

/**
 * Admin Lite workspace shell (GYM-32).
 *
 * Presentation only. This module is rendered exclusively by
 * `app/admin/layout.tsx`, which is the single Platform Admin authorization
 * boundary: it reads the canonical context, maps the decision with the shared
 * `adminShellState()`, and never reaches this file for an unauthenticated,
 * denied or unverified visitor.
 */

/** One focus treatment for every control in the shell. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** Shared treatment for the low-emphasis header controls (link and button). */
const secondaryControlClass = `rounded-full border border-border px-3 py-2 text-sm font-semibold text-foreground transition hover:border-border hover:text-foreground ${FOCUS}`;

/**
 * The existing logout flow, unchanged: a POST to the `/logout` route handler.
 * Kept in the shell so signing out stays reachable from every Admin page,
 * including the pages where data could not be loaded.
 */
function AdminLogoutForm() {
  return (
    <form method="POST" action={LOGOUT_PATH}>
      <Button variant="unstyled" type="submit" className={secondaryControlClass}>
        Log out
      </Button>
    </form>
  );
}

type AdminHeaderProps = {
  profile?: { email: string; photoVersion?: string | null };
  unreadNotifications: number;
};

function AdminWorkspaceHeader({ profile, unreadNotifications }: AdminHeaderProps) {
  return (
    <header className="border-b border-border bg-background">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
        <div className="min-w-0">
          <p className="flex items-center gap-2.5 font-semibold">
            <AdminMark />
            Platform Admin
          </p>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Organization onboarding for every gym on Gymtrack. This is not a gym
            workspace.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <AdminNotificationBell initialUnread={unreadNotifications} />
          <ThemeSwitch locale="en" />
          <Link href={SWITCH_WORKSPACE_PATH} className={secondaryControlClass} prefetch={false}>
            Switch workspace
          </Link>
          {profile ? <ProfileSessionBoundary><PersonalProfileDialog email={profile.email} photoVersion={profile.photoVersion ?? null}>
            <Button className={secondaryControlClass} type="button" variant="unstyled">My profile</Button>
          </PersonalProfileDialog></ProfileSessionBoundary> : null}
          <Link href="/forgot-password?intent=change" className={secondaryControlClass} prefetch={false}>Change password</Link>
          <AdminLogoutForm />
        </div>
      </div>
    </header>
  );
}

function AdminMark() {
  return (
    <span
      aria-hidden="true"
      className="flex size-[30px] shrink-0 items-center justify-center rounded-[9px] bg-primary text-[15px] font-extrabold text-primary-foreground"
    >
      G
    </span>
  );
}

/** The authorized Admin workspace: banner, section nav, and one main landmark. */
export function AdminShell({ children, profile, unreadNotifications = 0 }: { children: ReactNode } & Partial<AdminHeaderProps>) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground" lang="en">
      <a
        href="#admin-content"
        className={`sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-10 focus:rounded-lg focus:bg-card focus:px-4 focus:py-2 focus:font-semibold focus:text-foreground ${FOCUS}`}
      >
        Skip to main content
      </a>
      <AdminWorkspaceHeader profile={profile} unreadNotifications={unreadNotifications} />
      <div className="mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-10 lg:py-10">
        <AdminNavigation />
        <main id="admin-content" className="min-w-0">
          {children}
        </main>
      </div>
    </div>
  );
}

/**
 * The access check could not be completed: an outage, an unconfigured API, or a
 * malformed capability. No organization data was loaded, so none is shown.
 */
export function AdminUnavailableState() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground" lang="en">
      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <p className="flex items-center gap-2.5 font-semibold">
            <AdminMark />
            Gymtrack
          </p>
          <ThemeSwitch locale="en" />
        </div>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 py-12 sm:px-6">
        <section
          role="alert"
          aria-labelledby="admin-unavailable-heading"
          className="w-full max-w-xl rounded-2xl border border-warning-border bg-card p-6 sm:p-8"
        >
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-warning-foreground">
            Gymtrack Admin
          </p>
          <h1
            id="admin-unavailable-heading"
            className="mt-3 text-2xl font-semibold tracking-tight"
          >
            Admin access check is unavailable
          </h1>
          <p className="mt-3 leading-relaxed text-foreground/80">
            Gymtrack could not verify your Platform Admin access, so no
            organization data was loaded and nothing on this page can be acted
            on.
          </p>
          <p className="mt-3 leading-relaxed text-foreground/80">
            This is a service problem, not a change to your access. Your access
            is unchanged — try again in a moment.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Link
              href={ADMIN_LANDING_PATH}
              className={`rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 ${FOCUS}`}
              prefetch={false}
            >
              Retry
            </Link>
            <AdminLogoutForm />
          </div>
        </section>
      </main>
    </div>
  );
}
