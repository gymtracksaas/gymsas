import Link from "next/link";
import type { ReactNode } from "react";

import { Button } from "@/components/ui/button";

import { outlinedLinkClass } from "@/components/ui/link-styles";

export function Pagination({
  label,
  previous,
  next,
  children,
  appearance = "range",
  linkClassName = outlinedLinkClass,
}: {
  label: string;
  previous?: string | null;
  next?: string | null;
  children?: ReactNode;
  appearance?: "range" | "operational";
  linkClassName?: string;
}) {
  if (appearance === "operational") {
    return (
      <nav aria-label={label} className="flex flex-wrap gap-3">
        {previous && <Button asChild size="operational" variant="outline"><Link href={previous} prefetch={false}>Page précédente</Link></Button>}
        {next && <Button asChild size="operational" variant="outline"><Link href={next} prefetch={false}>Page suivante</Link></Button>}
      </nav>
    );
  }
  return (
    <nav aria-label={label} className="flex flex-wrap items-center justify-between gap-3">
      {previous ? <Link className={linkClassName} href={previous} prefetch={false}>Page précédente</Link> : <span />}
      <span className="text-sm text-muted-foreground tabular-nums">{children}</span>
      {next && <Link className={linkClassName} href={next} prefetch={false}>Page suivante</Link>}
    </nav>
  );
}
