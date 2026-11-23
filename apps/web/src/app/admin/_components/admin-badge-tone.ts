import type { OrganizationStatus } from "@/lib/api/admin";

/**
 * One badge vocabulary for the whole Admin segment (GYM-32, G2).
 *
 * This module is the single place the Admin decides what a badge *says*. Both
 * Admin surfaces render through it — the organization directory
 * (`organizations/_components/organization-directory-table.tsx`) and the
 * organization workspace (`organizations/[organizationId]/page.tsx`) — so a
 * lifecycle status cannot look one way on the list and another way on the page
 * it links to. It used to have two vocabularies; A3 left a note that the list
 * should adopt its badge and nobody did.
 *
 * Three properties are deliberate:
 *
 * 1. **No markup, no React.** It holds the *decision* (tone, word, glyph,
 *    description), so it can be unit tested by the bare Node test runner, which
 *    resolves neither the `@/` alias nor a bundler.
 * 2. **No value import of `@/lib/api/admin`.** That module reaches
 *    `server-api.ts`, whose dynamic `import("./auth.ts")` pulls `next/headers`
 *    into any browser bundle that touches it. `lib/api/admin-invitation-link.ts`
 *    set the same precedent, and `organization-directory-table.tsx` holds the
 *    rule in a test. The import above is type-only, so it is erased at build
 *    time and costs the test runner nothing.
 * 3. **Colour is redundant.** Every badge renders its word, and a lifecycle badge
 *    also renders a glyph and a plain-language description, so removing the
 *    colour never removes the information.
 */
export type AdminBadgeTone = "positive" | "caution" | "critical" | "neutral";

export function badgeToneClassName(tone: AdminBadgeTone): string {
  if (tone === "positive") return "border-success-border bg-success text-success-foreground";
  if (tone === "caution") return "border-warning-border bg-warning text-warning-foreground";
  if (tone === "critical") return "border-danger-border bg-danger text-danger-foreground";
  return "border-border bg-muted text-foreground";
}

/**
 * Shared shape, so every Admin badge reads the same.
 *
 * Identical to the staff `StatusPill` shape — same radius, same padding, same
 * `text-xs font-semibold uppercase tracking-wide` — for the same reason as the
 * tones: a status chip is one component of this product, not one per workspace.
 * The only addition is the `gap-1.5` the lifecycle glyph needs.
 */
export const ADMIN_BADGE_CLASS =
  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold uppercase tracking-wide";

/** Shared shape, so every badge a readiness check renders reads the same. */
export interface AdminBadgeView {
  readonly tone: AdminBadgeTone;
  /** The visible words. Never empty — color is never the only signal. */
  readonly label: string;
}

/**
 * A lifecycle badge's full vocabulary.
 *
 * `label` is the status word and is asserted equal to the canonical
 * `formatAdminLifecycleStatus(status)` by `admin-badge.test.mjs`, so the word
 * here cannot drift from the API vocabulary.
 */
export interface LifecycleBadgeView extends AdminBadgeView {
  /** Decorative glyph paired with the word so the badge is not colour-only. */
  readonly glyph: string;
  /** Plain-language meaning, used as the badge's accessible description. */
  readonly description: string;
}

/**
 * Total by construction: a new lifecycle status cannot be added to the API
 * vocabulary without this file failing to compile, so a badge can never be
 * missing for a status the Admin can see.
 */
const LIFECYCLE_BADGES: Readonly<Record<OrganizationStatus, LifecycleBadgeView>> = {
  provisioning: {
    tone: "caution",
    label: "Provisioning",
    glyph: "◐",
    description:
      "Onboarding in progress. Gymtrack activates it once every setup requirement is met.",
  },
  active: {
    tone: "positive",
    label: "Active",
    glyph: "●",
    description: "Setup is complete and the organization is ready for normal operation.",
  },
  suspended: {
    tone: "critical",
    label: "Suspended",
    glyph: "■",
    description:
      "Operational access is restricted. Owners retain limited read access.",
  },
};

/** The one lifecycle vocabulary, wherever a status is being rendered. */
export function lifecycleBadge(status: OrganizationStatus): LifecycleBadgeView {
  return LIFECYCLE_BADGES[status];
}

/**
 * Tone for a lifecycle status: `provisioning` is "caution" (work still to do),
 * `active` is "positive", `suspended` is "critical".
 *
 * Reads the shared vocabulary rather than restating the mapping, so the tone a
 * caller sees is always the tone the badge renders.
 */
export function lifecycleStatusTone(status: OrganizationStatus): AdminBadgeTone {
  return lifecycleBadge(status).tone;
}

/** Readiness badge content: the label is what makes the state readable. */
export function readinessBadge(ready: boolean): AdminBadgeView {
  return { tone: ready ? "positive" : "caution", label: ready ? "Ready" : "Needs setup" };
}