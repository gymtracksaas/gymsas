import { redirect } from "next/navigation";

import { ADMIN_LANDING_PATH } from "./_components/admin-shell-model";

/**
 * `/admin` is an entry point, not a screen: it redirects to the organization
 * list, the only workspace Admin Lite has.
 *
 * The landing path is a named constant rather than an inline literal so the
 * "cannot loop" property is checkable: the destination is a *distinct child
 * route* of the Admin segment (`/admin/organizations`), not `/admin` itself, so
 * re-entering the index is impossible and the layout's authorization check runs
 * exactly once per visit. Note this redirect happens inside the layout, so a
 * denied or unverified visitor never reaches it.
 */
export default function AdminHomePage() {
  redirect(ADMIN_LANDING_PATH);
}