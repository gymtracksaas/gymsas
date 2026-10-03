import type { LifecycleBadge } from "./organization-directory.ts";

/**
 * Lifecycle badge (GYM-32).
 *
 * The badge is a Client Component by inheritance: it is rendered inside the
 * directory table, which needs client state for search and filtering. It has no
 * `"use client"` directive of its own, so it can never be lifted into the server
 * tree by accident.
 *
 * Accessibility: the label states the status in words and the glyph repeats it
 * non-chromatically, so removing the colour does not remove the information.
 */
export function LifecycleBadgeView({ badge }: { badge: LifecycleBadge }) {
  return (
    <span
      className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${badge.badgeClassName}`}
      title={badge.description}
    >
      <span aria-hidden="true">{badge.icon}</span>
      {badge.label}
      <span className="sr-only">{badge.description}</span>
    </span>
  );
}