/**
 * Workspace breadcrumb for the Admin segment (GYM-32).
 *
 * The shell renders "Gymtrack / Platform Admin" on every authorized Admin page so
 * a person who also owns a gym can tell, before reading anything else, which
 * workspace they are in. Nested Admin pages pass a longer trail.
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
                <span aria-hidden="true" className="text-slate-600">
                  /
                </span>
              ) : null}
              {isCurrent || item.href === undefined ? (
                <span
                  aria-current={isCurrent ? "page" : undefined}
                  className={isCurrent ? "font-semibold text-white" : "text-slate-400"}
                >
                  {item.label}
                </span>
              ) : (
                <Link
                  href={item.href}
                  className="rounded text-slate-400 underline-offset-4 hover:text-white hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400"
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