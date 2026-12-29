/**
 * The four sections of the organization workspace (GYM-32, G1).
 *
 * Declared once so the in-page navigation and the sections themselves cannot
 * drift apart: `page.tsx` reads the keyed entries for its `id`/`aria-labelledby`
 * pair, and `section-nav.tsx` renders `WORKSPACE_SECTION_LIST` from the same
 * object. An anchor with no matching `id` is a silent dead link, so there is a
 * single source of truth and no runtime lookup that can fail.
 *
 * `headingId` is separate from `id` on purpose: `id` is the scroll target, while
 * `headingId` is what each `<section>` is labelled by.
 */
export interface WorkspaceSection {
  /** Stable scroll target. */
  readonly id: string;
  /** Visible anchor text. */
  readonly label: string;
  /** `id` of the `<h2>` that labels the section. */
  readonly headingId: string;
}

export const WORKSPACE_SECTIONS = {
  overview: { id: "overview", label: "Overview", headingId: "org-details-heading" },
  sites: { id: "sites", label: "Sites", headingId: "sites-heading" },
  subscription: { id: "subscription", label: "Subscription", headingId: "subscription-heading" },
  readiness: {
    id: "readiness",
    label: "Readiness & lifecycle",
    headingId: "readiness-heading",
  },
  ownerInvitation: {
    id: "owner-invitation",
    label: "Owner invitation",
    headingId: "owner-heading",
  },
} as const satisfies Record<string, WorkspaceSection>;

/**
 * Display order for the in-page navigation.
 *
 * This must be the page's reading order, because that is the order a person
 * reads the anchors in and the order their eyes travel in afterwards. The detail
 * page renders two columns: details and sites on the left, then readiness and the
 * Owner invitation in the aside. Flattened into one linear sequence that is
 * Overview, Sites, Readiness & lifecycle, Owner invitation — which is what this
 * list says.
 *
 * It used to list the Owner invitation before readiness while the page rendered
 * them the other way round, so clicking the third anchor moved the viewport
 * backwards relative to the list above it. `page.tsx` renders in the order named
 * here, and `admin-organization-detail.test.mjs` derives the order from the page
 * source and compares it with this list, so the two cannot drift again.
 */
export const WORKSPACE_SECTION_LIST: readonly WorkspaceSection[] = [
  WORKSPACE_SECTIONS.overview,
  WORKSPACE_SECTIONS.sites,
  WORKSPACE_SECTIONS.subscription,
  WORKSPACE_SECTIONS.readiness,
  WORKSPACE_SECTIONS.ownerInvitation,
];

/** Plain `#fragment`, so in-page navigation works with zero JavaScript. */
export function workspaceSectionHref(section: WorkspaceSection): string {
  return `#${section.id}`;
}