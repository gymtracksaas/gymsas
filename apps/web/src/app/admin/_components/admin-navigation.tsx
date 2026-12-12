"use client";

/**
 * Admin section navigation (GYM-32).
 *
 * A Client Component for exactly one reason: `usePathname()` is how the browser
 * knows which page it is on, and highlighting the current section is presentation
 * only. Nothing here decides access. The Platform Admin capability is checked
 * server-side in `app/admin/layout.tsx`, before this component is ever rendered.
 *
 * The active state is not colour-only. It is exposed programmatically as
 * `aria-current="page"` and visibly as a left rule plus a weight and fill change,
 * so it survives a monochrome display and a screen reader alike.
 *
 * No `title` attribute: each label ("Organizations", "Create organization") is
 * self-describing, so a hover tooltip would add a pointer-only channel for
 * information a keyboard and screen-reader user cannot reach. `destination.description`
 * stays in the model as the vocabulary of record, not as rendered-only text.
 */

import { usePathname } from "next/navigation";

import { IntentPrefetchLink } from "@/components/intent-prefetch-link";

import { ADMIN_SECTION_DESTINATIONS, resolveActiveAdminDestination } from "./admin-shell-model";

/** Shared focus treatment: every shell control shows a visible focus ring. */
const FOCUS = "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

function itemClass(isCurrent: boolean): string {
  return [
    "flex items-center gap-2 rounded-lg border-l-4 px-3 py-2 text-sm no-underline transition",
    // The 4px rule is always present so the marker does not shift the label.
    isCurrent ? "border-primary bg-card font-semibold text-foreground" : "border-transparent text-foreground/80 hover:bg-card hover:text-foreground",
    FOCUS,
  ].join(" ");
}

export function AdminNavigation() {
  const pathname = usePathname();
  const active = resolveActiveAdminDestination(pathname ?? "");

  return (
    <nav
      aria-label="Platform Admin"
      className="lg:sticky lg:top-8 lg:self-start"
    >
      <p className="px-3 text-xs font-semibold uppercase tracking-[0.18em] text-muted-foreground">
        Organizations
      </p>
      <ul className="relative mt-2 flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:gap-1 lg:overflow-visible lg:pb-0">
        {ADMIN_SECTION_DESTINATIONS.map((destination) => {
          const isCurrent = active !== null && active.id === destination.id;
          return (
            <li key={destination.id} className="shrink-0 lg:shrink">
              <IntentPrefetchLink
                href={destination.href}
                current={isCurrent}
                aria-current={isCurrent ? active.ariaCurrent : undefined}
                className={itemClass(isCurrent)}
              >
                {destination.label}
                {isCurrent ? <span className="sr-only"> (current page)</span> : null}
              </IntentPrefetchLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}