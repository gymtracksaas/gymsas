import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { decideAdminAccess } from "@/lib/api/admin-access";
import {
  getWorkspaceBootstrap,
  isSessionInvalidated,
  SESSION_INVALIDATED_REAUTH_PATH,
} from "@/lib/api/workspace-bootstrap";
import { AdminSessionGuard } from "./_components/admin-session-guard";
import { AdminShell, AdminUnavailableState } from "./_components/admin-shell";
import { adminShellState } from "./_components/admin-shell-model";

/**
 * Admin Lite shell (GYM-32).
 *
 * This layout is the ONLY Platform Admin authorization boundary. Every page under
 * `/admin` renders inside it, so a new Admin route is protected by existing.
 *
 * Authorization is read from the canonical server-side `getMeContext()` and
 * mapped by the shared `decideAdminAccess()`, which returns one of four
 * outcomes. `adminShellState()` turns that outcome into the only three things the
 * shell may do, and this file is the only place that acts on it:
 *
 *   - `unauthenticated` -> `/login`
 *   - `forbidden`       -> `/no-access`  (an explicit denial only: a 403, or a
 *                         200 stating `platformAdmin: false`)
 *   - `unavailable`     -> render the retry state
 *   - `authorized`      -> render the Admin workspace
 *
 * Two properties are load-bearing:
 *
 *   1. No second capability parser. This file never reads the capability value,
 *      never normalizes the context, and never authorizes from props, search
 *      params, client state or a cookie it resolves itself.
 *   2. An outage never becomes an access decision. The unavailable state has no
 *      redirect target, so a service failure cannot be shown as "you do not have
 *      access".
 *
 * `/admin` is in the Next proxy's protected list, so the proxy refreshes the
 * Supabase session and sends a signed-out visitor to `/login` first. That hop is
 * optimistic authentication only; it performs no Platform Admin authorization.
 */
export const dynamic = "force-dynamic";

/**
 * The product suffix for every page under `/admin`.
 *
 * A page title is relative, so this template is what turns `Organizations` into
 * `Organizations · Platform Admin`. Any page that sets an absolute title
 * silently opts out of it and renders with a different suffix from its
 * neighbours, which is why `admin-shell-architecture.test.mjs` holds every Admin
 * page to a relative title.
 */
export const metadata: Metadata = {
  title: {
    default: "Platform Admin · Gymtrack",
    template: "%s · Platform Admin",
  },
};

export default async function AdminLayout({ children }: LayoutProps<"/admin">) {
  const bootstrap = await getWorkspaceBootstrap();
  if (isSessionInvalidated(bootstrap)) redirect(SESSION_INVALIDATED_REAUTH_PATH);
  if (bootstrap.kind === "credential_required") redirect("/start");
  if (bootstrap.kind === "first_site_required") redirect("/onboarding/first-site");
  const state = adminShellState(decideAdminAccess(
    bootstrap.kind === "ready"
      ? { ok: true, context: bootstrap.context }
      : { ok: false, reason: bootstrap.kind === "denied" ? "forbidden" : bootstrap.kind },
  ));

  if (state.kind === "redirect") redirect(state.href);

  if (state.kind === "unavailable" || bootstrap.kind !== "ready") return <AdminUnavailableState />;

  const { user, unreadPlatformNotifications } = bootstrap.context;
  const profile = { email: user.email ?? "Compte Gymtrack", photoVersion: user.photoVersion };
  return (
    <AdminSessionGuard>
      <AdminShell profile={profile} unreadNotifications={unreadPlatformNotifications}>{children}</AdminShell>
    </AdminSessionGuard>
  );
}
