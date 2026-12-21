/**
 * Pure routing decision for `/start`.
 *
 * `/start` is the canonical post-authentication decision route. Its input is
 * deliberately split across two runtimes:
 *
 *   - the server component resolves the verified access context
 *     (`getMeContext()`), which the browser cannot see;
 *   - the client reads `PendingInvitationStore`, which the server cannot see.
 *
 * The server therefore passes down ONLY a `StartRoutingContext` — a boolean, a
 * count, and a status. No organization name, id, email, or invitation token
 * crosses into client props.
 *
 * Priority is fixed:
 *   1. a live pending invitation always wins, because an unaccepted invitation
 *      is time-sensitive and the whole point of the flow;
 *   2. otherwise the workspace the account actually has.
 *
 * Two failure states are kept strictly apart:
 *   - `unavailable` — the API could not be reached or answered unusably. This
 *     NEVER becomes "no access": reporting an infrastructure outage as an
 *     access decision would be a lie about the account's authorization.
 *   - `forbidden` — the API explicitly denied access.
 */
// Type-only: erased at runtime, so the unit-test runner never resolves it.
import type { MeContext } from "../api/me-context.ts";

export type StartRoutingContext =
  | { status: "unauthenticated" }
  | { status: "forbidden" }
  | { status: "unavailable" }
  | { status: "ready"; platformAdmin: boolean; organizationCount: number };

export type StartDestination =
  /** Finish the pending invitation first. */
  | "invite"
  | "admin"
  | "dashboard"
  | "no-access"
  | "login"
  /** Both an Admin workspace and staff organizations: let the user choose. */
  | "chooser"
  /** Rendered in place; never converted into an access decision. */
  | "unavailable"
  /** Rendered in place. */
  | "forbidden";

/**
 * Reduce the verified context to the minimum a router decision needs. Anything
 * unusable becomes `unavailable` rather than an empty-organization reading.
 */
export function toStartRoutingContext(
  result: { ok: true; context: MeContext } | { ok: false; reason: string },
): StartRoutingContext {
  if (!result.ok) {
    if (result.reason === "unauthenticated") return { status: "unauthenticated" };
    if (result.reason === "forbidden") return { status: "forbidden" };
    return { status: "unavailable" };
  }
  return {
    status: "ready",
    platformAdmin: result.context.platformAdmin,
    organizationCount: result.context.organizations.length,
  };
}

export function decideStartRoute(input: {
  context: StartRoutingContext;
  hasPendingInvitation: boolean;
}): StartDestination {
  const { context } = input;

  // 1. Pending invitation outranks every workspace decision.
  if (input.hasPendingInvitation) return "invite";

  if (context.status === "unauthenticated") return "login";
  if (context.status === "unavailable") return "unavailable";
  if (context.status === "forbidden") return "forbidden";

  const hasOrganizations = context.organizationCount > 0;
  if (context.platformAdmin) {
    return hasOrganizations ? "chooser" : "admin";
  }
  return hasOrganizations ? "dashboard" : "no-access";
}

export function staffWorkspacePath(context: StartRoutingContext): "/dashboard" | "/select-organization" {
  return context.status === "ready" && context.organizationCount > 1 ? "/select-organization" : "/dashboard";
}

export function directLoginRedirect(context: StartRoutingContext): string | null {
  const destination = decideStartRoute({ context, hasPendingInvitation: false });
  if (destination === "chooser") return "/start";
  if (destination === "admin") return "/admin";
  if (destination === "no-access") return "/no-access";
  if (destination === "dashboard") {
    const path = staffWorkspacePath(context);
    return path === "/dashboard" ? null : path;
  }
  return "/start";
}

export function directLoginCanonicalHref(location: Pick<URL, "pathname" | "search" | "hash">, organizationId: string): string | null {
  const query = new URLSearchParams(location.search);
  if (location.pathname !== "/dashboard" || query.getAll("entry").join() !== "login" || query.has("organization")) return null;
  query.delete("entry");
  query.set("organization", organizationId);
  return `/dashboard?${query.toString()}${location.hash}`;
}
