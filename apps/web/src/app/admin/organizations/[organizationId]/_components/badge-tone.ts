import type { OrganizationStatus } from "@/lib/api/admin";

/**
 * One badge visual language for the whole Admin space (GYM-32, G2).
 *
 * Deliberately a dependency-free `.ts` module: it holds the *decision* (which
 * tone) rather than markup, so it can be unit tested without a React renderer or
 * a bundler alias, and so the organizations list page can later import the same
 * tone instead of inventing a second one.
 *
 * The value import of `formatAdminLifecycleStatus` lives in `admin-badge.tsx`
 * instead of here, on purpose: this module must stay loadable by the bare Node
 * test runner, which resolves neither the `@/` alias nor a bundler. The type-only
 * import above is erased at build time, so it costs the test runner nothing.
 *
 * Accessibility rule encoded here: a tone is only ever a *redundant* cue. Every
 * badge renders a text label next to its color, so status is never conveyed by
 * color alone.
 */
export type AdminBadgeTone = "positive" | "caution" | "critical" | "neutral";

/**
 * Dark surfaces only (slate-950/900/800) with the existing emerald/amber
 * accents, matching the palette already used by this page.
 */
export function badgeToneClassName(tone: AdminBadgeTone): string {
  if (tone === "positive") return "bg-emerald-950 text-emerald-300";
  if (tone === "caution") return "bg-amber-950 text-amber-300";
  if (tone === "critical") return "bg-rose-950 text-rose-200";
  return "bg-slate-800 text-slate-300";
}

/** Shared shape, so every Admin badge reads the same. */
export const ADMIN_BADGE_CLASS =
  "inline-flex items-center rounded-full px-3 py-1 text-xs font-semibold";

export interface AdminBadgeView {
  readonly tone: AdminBadgeTone;
  /** The visible words. Never empty — color is never the only signal. */
  readonly label: string;
}

/**
 * Tone for a lifecycle status: `provisioning` is "caution" (work still to do),
 * `active` is "positive", `suspended` is "critical".
 *
 * Returns the tone only. The status *word* comes from the canonical
 * `formatAdminLifecycleStatus`, so the visible label stays identical wherever the
 * status is rendered and cannot drift from the API vocabulary.
 */
export function lifecycleStatusTone(status: OrganizationStatus): AdminBadgeTone {
  if (status === "active") return "positive";
  if (status === "provisioning") return "caution";
  return "critical";
}

/** Readiness badge content: the label is what makes the state readable. */
export function readinessBadge(ready: boolean): AdminBadgeView {
  return { tone: ready ? "positive" : "caution", label: ready ? "Ready" : "Needs setup" };
}