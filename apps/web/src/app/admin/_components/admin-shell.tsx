import Link from "next/link";
import type { ReactNode } from "react";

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
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400";

/** Shared treatment for the low-emphasis header controls (link and button). */
const secondaryControlClass = `rounded-lg border border-slate-700 px-3 py-2 text-sm font-semibold text-slate-200 transition hover:border-slate-500 hover:text-white ${FOCUS}`;

/**
 * The existing logout flow, unchanged: a POST to the `/logout` route handler.
 * Kept in the shell so signing out stays reachable from every Admin page,
 * including the pages where data could not be loaded.
 */
function AdminLogoutForm() {
  return (
    <form method="POST" action={LOGOUT_PATH}>
      <button type="submit" className={secondaryControlClass}>
        Log out
      </button>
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
    <header className="border-b border-slate-800 bg-slate-950">
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 lg:flex-row lg:items-center lg:justify-between lg:gap-8">
        <div className="min-w-0">
          <AdminBreadcrumbs
            label="Workspace"
            items={[{ label: "Gymtrack", href: "/" }, { label: "Platform Admin" }]}
          />
          <p className="mt-1 text-sm text-slate-400">
            Organization onboarding for every gym on Gymtrack. This is not a gym
            workspace.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={SWITCH_WORKSPACE_PATH}
            title="Leave Platform Admin and open one of your own gym workspaces."
            className={secondaryControlClass}
          >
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
    <div className="flex min-h-screen flex-col bg-slate-950 text-white">
      <a
        href="#admin-content"
        className={`sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-10 focus:rounded-lg focus:bg-slate-900 focus:px-4 focus:py-2 focus:font-semibold focus:text-white ${FOCUS}`}
      >
        Skip to main content
      </a>
      <AdminWorkspaceHeader />
      <div className="mx-auto grid w-full max-w-7xl flex-1 gap-6 px-4 py-6 sm:px-6 lg:grid-cols-[14rem_minmax(0,1fr)] lg:gap-10 lg:py-10">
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
    <div className="flex min-h-screen flex-col bg-slate-950 text-white">
      <header className="border-b border-slate-800">
        <div className="mx-auto w-full max-w-7xl px-4 py-4 sm:px-6">
          <AdminBreadcrumbs label="Workspace" items={[{ label: "Gymtrack" }]} />
        </div>
      </header>
      <main className="flex flex-1 items-center justify-center px-4 py-12 sm:px-6">
        <section
          role="alert"
          aria-labelledby="admin-unavailable-heading"
          className="w-full max-w-xl rounded-2xl border border-amber-900 bg-slate-900 p-6 sm:p-8"
        >
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-amber-300">
            Gymtrack Admin
          </p>
          <h1
            id="admin-unavailable-heading"
            className="mt-3 text-2xl font-semibold tracking-tight"
          >
            Admin access check is unavailable
          </h1>
          <p className="mt-3 leading-relaxed text-slate-300">
            Gymtrack could not verify your Platform Admin access, so no
            organization data was loaded and nothing on this page can be acted
            on.
          </p>
          <p className="mt-3 leading-relaxed text-slate-300">
            This is a service problem, not a change to your access. Your access
            is unchanged — try again in a moment.
          </p>
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <Link
              href={ADMIN_LANDING_PATH}
              className={`rounded-lg bg-emerald-500 px-4 py-2 text-sm font-semibold text-slate-950 transition hover:bg-emerald-400 ${FOCUS}`}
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