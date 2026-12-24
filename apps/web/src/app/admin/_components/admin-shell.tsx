import { Button } from "@/components/ui/button";
import Link from "next/link";
import type { ReactNode } from "react";
import { ThemeSwitch } from "@/components/theme-switch";

import { AdminBreadcrumbs } from "./admin-breadcrumbs";
import { AdminNavigation } from "./admin-navigation";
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
 *
 * The shell therefore claims nothing about the visitor: the "Platform Admin"
 * breadcrumb and the section navigation only exist on the authorized branch.
 * `AdminUnavailableState()` renders without them, because an access check that
 * could not complete is not an access grant.
 */

/** One focus treatment for every control in the shell. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** Shared treatment for the low-emphasis header controls (link and button). */
const secondaryControlClass = `rounded-lg border border-border px-3 py-2 text-sm font-semibold text-foreground transition hover:border-border hover:text-foreground ${FOCUS}`;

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

/**
 * Workspace identity plus the two actions that leave the Admin workspace.
 *
 * "Gymtrack / Platform Admin" is stated in a breadcrumb and repeated in one plain
 * sentence, because a person who is also a gym Owner must not have to guess which
 * workspace a screen belongs to.
 */
function AdminWorkspaceHeader() {
  return (
    <header className="border-b border-border bg-background">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
        <div className="min-w-0">
          <AdminBreadcrumbs
            label="Workspace"
            items={[{ label: "Gymtrack", href: "/" }, { label: "Platform Admin" }]}
          />
          <p className="mt-1 text-sm text-muted-foreground">
            Organization onboarding for every gym on Gymtrack. This is not a gym
            workspace.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ThemeSwitch locale="en" />
          <Link href={SWITCH_WORKSPACE_PATH} className={secondaryControlClass} prefetch={false}>
            Switch workspace
          </Link>
          <AdminLogoutForm />
        </div>
      </div>
    </header>
  );
}

/** The authorized Admin workspace: banner, section nav, and one main landmark. */
export function AdminShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground" lang="en">
      <a
        href="#admin-content"
        className={`sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-10 focus:rounded-lg focus:bg-card focus:px-4 focus:py-2 focus:font-semibold focus:text-foreground ${FOCUS}`}
      >
        Skip to main content
      </a>
      <AdminWorkspaceHeader />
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
 *
 * This is deliberately not the access-denied page. It says so in its own copy,
 * offers a retry, and claims no Platform Admin identity: no section navigation,
 * no "Platform Admin" breadcrumb. A visitor whose access check failed learns
 * that the service is the problem and nothing about their own entitlements.
 */
export function AdminUnavailableState() {
  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground" lang="en">
      <header className="border-b border-border">
        <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <AdminBreadcrumbs label="Workspace" items={[{ label: "Gymtrack" }]} />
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
              className={`rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition hover:bg-primary/90 ${FOCUS}`}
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
