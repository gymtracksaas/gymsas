import Link from "next/link";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

import { outlinedLinkClass } from "@/components/ui/link-styles";

export type PaginationNavigation = "push" | "replace" | "document";

const linkModes = {
  push: {},
  replace: { replace: true, scroll: false },
  document: { target: "_top" },
} as const;

export function Pagination({
  label,
  previous,
  next,
  children,
  appearance = "range",
  linkClassName = outlinedLinkClass,
  navigation = "push",
  previousLabel = "Page précédente",
  nextLabel = "Page suivante",
}: {
  label: string;
  previous?: string | null;
  next?: string | null;
  children?: ReactNode;
  appearance?: "range" | "operational";
  linkClassName?: string;
  navigation?: PaginationNavigation;
  previousLabel?: string;
  nextLabel?: string;
}) {
  const mode = linkModes[navigation];
  if (appearance === "operational") {
    return (
      <nav aria-label={label} className="flex flex-wrap gap-3">
        {previous && <Button asChild size="operational" variant="outline"><Link {...mode} href={previous} prefetch={false}>{previousLabel}</Link></Button>}
        {next && <Button asChild size="operational" variant="outline"><Link {...mode} href={next} prefetch={false}>{nextLabel}</Link></Button>}
      </nav>
    );
  }
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-3">
      {previous ? <Link {...mode} className={linkClassName} href={previous} prefetch={false}>{previousLabel}</Link> : <span />}
      <span className="text-sm text-muted-foreground tabular-nums">{children}</span>
      {next && <Link {...mode} className={linkClassName} href={next} prefetch={false}>{nextLabel}</Link>}
    </nav>
  );
}
