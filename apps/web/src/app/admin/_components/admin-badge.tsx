import type { ReactNode } from "react";

import type { OrganizationStatus } from "@/lib/api/admin";

import {
  ADMIN_BADGE_CLASS,
  badgeToneClassName,
  lifecycleBadge,
  readinessBadge,
  type AdminBadgeTone,
} from "./admin-badge-tone";

/**
 * The one badge component for the whole Admin segment (GYM-32, G2).
 *
 * Presentation only, over the pure decisions in `admin-badge-tone.ts`. It is
 * reachable from a Server Component *and* from a Client Component: its only
 * import of `@/lib/api/admin` is type-only, so importing this module from the
 * browser costs nothing and can never pull `server-api.ts` in behind it.
 *
 * No lifecycle or readiness rule lives here. `lifecycleBadge()` and
 * `readinessBadge()` are the only sources of tone, the status itself is whatever
 * the API reported, and the word is the canonical status word.
 */

/**
 * `glyph` and `description` are optional, because a badge only needs them when
 * the decision supplies them: a lifecycle badge carries both, and a readiness
 * badge is a bare word plus its tone.
 *
 * Both are accessibility properties, not decoration. `description` is rendered
 * once as screen-reader text and offered as the hover title, and `glyph` is
 * marked `aria-hidden` so it is a second visual cue rather than a third spoken
 * word.
 */
export function AdminBadge({
  tone,
  glyph,
  description,
  children,
}: {
  tone: AdminBadgeTone;
  glyph?: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <span className={`${ADMIN_BADGE_CLASS} ${badgeToneClassName(tone)}`} title={description}>
      {glyph === undefined ? null : <span aria-hidden="true">{glyph}</span>}
      {children}
      {description === undefined ? null : <span className="sr-only">{description}</span>}
    </span>
  );
}

/**
 * provisioning / active / suspended.
 *
 * The colour is a redundant cue only: the canonical status word is always
 * rendered beside it, a glyph repeats it non-chromatically, and the plain
 * meaning is available to a screen reader.
 */
export function LifecycleStatusBadge({ status }: { status: OrganizationStatus }) {
  const badge = lifecycleBadge(status);
  return (
    <AdminBadge tone={badge.tone} glyph={badge.glyph} description={badge.description}>
      {badge.label}
    </AdminBadge>
  );
}

export function ReadinessBadge({ ready }: { ready: boolean }) {
  const badge = readinessBadge(ready);
  return <AdminBadge tone={badge.tone}>{badge.label}</AdminBadge>;
}