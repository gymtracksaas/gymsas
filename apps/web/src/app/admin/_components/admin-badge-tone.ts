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

/**
 * Dark surfaces only (slate-950/900/800) with the existing emerald/amber/rose
 * accents, matching the palette already used across the Admin segment.
 *
 * The border is part of the tone, not of the shape: `ADMIN_BADGE_CLASS` draws a
 * `border` and this supplies the colour for it, so a lifecycle status keeps a
 * visible outline on every surface it is rendered on.
 */
export function badgeToneClassName(tone: AdminBadgeTone): string {
  if (tone === "positive") return "border-emerald-700 bg-emerald-950 text-emerald-100";
  if (tone === "caution") return "border-amber-700 bg-amber-950 text-amber-100";
  if (tone === "critical") return "border-rose-700 bg-rose-950 text-rose-100";
  return "border-slate-700 bg-slate-800 text-slate-300";
}

/** Shared shape, so every Admin badge reads the same. */
export const ADMIN_BADGE_CLASS =
  "inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold";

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
    description: "Setup is complete and the organization is open for members.",
  },
  suspended: {
    tone: "critical",
    label: "Suspended",
    glyph: "■",
    description: "Access is closed. Data and Owner membership are kept.",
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