/**
 * Admin Lite (GYM-32) — the Platform Admin authorization decision.
 *
 * The capability comes from the canonical `GET /v1/me/context` normalizer that
 * GYM-31 owns. This module adds no parsing of its own: it turns an already
 * normalized `MeContextResult` into the four outcomes the Admin layout renders.
 *
 * The distinction that matters, and that a duplicate parser used to blur:
 *
 *   - a `200` carrying `platformAdmin: false` is an **access denial**, so a
 *     confirmed non-Admin is redirected to `/no-access`;
 *   - a malformed or missing capability is **not** an access denial. The
 *     canonical normalizer already collapses that to `unavailable`, which
 *     renders the service-problem state instead. An outage must never be
 *     reported as "you do not have access".
 *
 * Keeping the decision pure also makes it directly testable: the layout itself
 * is a Server Component and cannot be exercised by the unit-test runner.
 */

import type { MeContextResult } from "./me-context.ts";

export type AdminAccessDecision =
  | { readonly kind: "authorized" }
  | { readonly kind: "unauthenticated" }
  | { readonly kind: "forbidden" }
  | { readonly kind: "unavailable" };

/** Map a canonical `MeContextResult` onto the Admin layout's four states. */
export function decideAdminAccess(result: MeContextResult): AdminAccessDecision {
  if (!result.ok) {
    if (result.reason === "unauthenticated") return { kind: "unauthenticated" };
    // A 403 from the API is an explicit access denial.
    if (result.reason === "forbidden") return { kind: "forbidden" };
    return { kind: "unavailable" };
  }
  // `platformAdmin` is a strict boolean here: the normalizer rejects a missing
  // or malformed capability outright rather than defaulting it to `false`.
  return result.context.platformAdmin ? { kind: "authorized" } : { kind: "forbidden" };
}