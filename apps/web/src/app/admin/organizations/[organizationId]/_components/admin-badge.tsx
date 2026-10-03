import type { ReactNode } from "react";

import {
  formatAdminLifecycleStatus,
  type OrganizationStatus,
} from "@/lib/api/admin";

import {
  ADMIN_BADGE_CLASS,
  badgeToneClassName,
  lifecycleStatusTone,
  readinessBadge,
  type AdminBadgeTone,
} from "./badge-tone";

/**
 * Presentation-only wrappers around the pure badge decisions in `badge-tone.ts`.
 *
 * No lifecycle or readiness rule lives here: `lifecycleStatusTone` and
 * `readinessBadge` are the only sources of tone, the status word comes from the
 * canonical `formatAdminLifecycleStatus`, and the status itself is whatever the
 * API reported.
 */

export function AdminBadge({
  tone,
  children,
}: {
  tone: AdminBadgeTone;
  children: ReactNode;
}) {
  return (
    <span className={`${ADMIN_BADGE_CLASS} ${badgeToneClassName(tone)}`}>{children}</span>
  );
}

/**
 * provisioning / active / suspended.
 *
 * The color is a redundant cue only — the canonical status word is always
 * rendered beside it, so the badge is readable without color perception.
 */
export function LifecycleStatusBadge({ status }: { status: OrganizationStatus }) {
  return (
    <AdminBadge tone={lifecycleStatusTone(status)}>
      {formatAdminLifecycleStatus(status)}
    </AdminBadge>
  );
}

export function ReadinessBadge({ ready }: { ready: boolean }) {
  const badge = readinessBadge(ready);
  return <AdminBadge tone={badge.tone}>{badge.label}</AdminBadge>;
}