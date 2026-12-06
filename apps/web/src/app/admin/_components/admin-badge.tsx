import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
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
 * once as screen-reader text, and `glyph` is marked `aria-hidden` so it is a
 * second visual cue rather than a third spoken word.
 *
 * There is deliberately no `title` attribute. It used to carry the same sentence
 * as the `sr-only` span, which meant a hover tooltip and the screen-reader text
 * said the identical thing twice while the two audiences got different
 * information: a mouse user saw the sentence, a keyboard user who never hovers
 * saw only the status word. One description, available to everyone, is the
 * coherent version: the word is always visible, the sentence is always in the
 * accessibility tree, and neither is repeated. Measured at 375/768/1440, the
 * visible badge is one short pill, so the sentence does not need a tooltip to be
 * findable.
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
    <Badge className={`${ADMIN_BADGE_CLASS} ${badgeToneClassName(tone)}`}>
      {glyph === undefined ? null : <span aria-hidden="true">{glyph}</span>}
      {children}
      {description === undefined ? null : <span className="sr-only">{description}</span>}
    </Badge>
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