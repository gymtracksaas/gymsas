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
  ownerInvitation: {
    id: "owner-invitation",
    label: "Owner invitation",
    headingId: "owner-heading",
  },
  readiness: {
    id: "readiness",
    label: "Readiness & lifecycle",
    headingId: "readiness-heading",
  },
} as const satisfies Record<string, WorkspaceSection>;

/** Display order for the in-page navigation. */
export const WORKSPACE_SECTION_LIST: readonly WorkspaceSection[] = [
  WORKSPACE_SECTIONS.overview,
  WORKSPACE_SECTIONS.sites,
  WORKSPACE_SECTIONS.ownerInvitation,
  WORKSPACE_SECTIONS.readiness,
];

/** Plain `#fragment`, so in-page navigation works with zero JavaScript. */
export function workspaceSectionHref(section: WorkspaceSection): string {
  return `#${section.id}`;
}