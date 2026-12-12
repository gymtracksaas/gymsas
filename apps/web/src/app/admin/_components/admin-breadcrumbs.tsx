/**
 * Workspace breadcrumb for the Admin segment (GYM-32).
 *
 * The shell renders "Gymtrack / Platform Admin" on every authorized Admin page so
 * a person who also owns a gym can tell, before reading anything else, which
 * workspace they are in.
 *
 * It stays a two-item trail on every page, including a organization's own page,
 * and that is deliberate. The header answers "which workspace am I in?" — a
 * question the whole segment shares — while "which organization am I in?" is
 * answered by the page itself: its `h1` is the organization name and its
 * browser/tab title is that same name. Extending the header trail with per-page
 * data would mean either a second breadcrumb bar directly below the first or a
 * context provider to hand the name up to a layout that cannot await its child;
 * both cost more than they tell a person who can already read the `h1`.
 *
 * `items` therefore exists for the trail to grow as the segment does, not for
 * pages to append to it today.
 *
 * Presentational and side-effect free: no request context, no client state, no
 * capability read. The current item carries `aria-current="page"`, and every
 * ancestor is a real link so the trail is navigable.
 */

import Link from "next/link";

export interface AdminBreadcrumbItem {
  readonly label: string;
  /** Omitted on the current item, which is not a link. */
  readonly href?: string;
}

export function AdminBreadcrumbs({
  items,
  label = "Breadcrumb",
}: {
  readonly items: readonly AdminBreadcrumbItem[];
  readonly label?: string;
}) {
  const trail = items.length > 0 ? items : [{ label: "Gymtrack" }];

  return (
    <nav aria-label={label}>
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        {trail.map((item, index) => {
          const isCurrent = index === trail.length - 1;
          return (
            <li key={`${item.label}-${index}`} className="flex items-center gap-2">
              {index > 0 ? (
                <span aria-hidden="true" className="text-muted-foreground">
                  /
                </span>
              ) : null}
              {isCurrent || item.href === undefined ? (
                <span
                  aria-current={isCurrent ? "page" : undefined}
                  className={isCurrent ? "font-semibold text-foreground" : "text-muted-foreground"}
                >
                  {item.label}
                </span>
              ) : (
                <Link
                  href={item.href}
                  className="rounded text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                  prefetch={false}
                >
                  {item.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}