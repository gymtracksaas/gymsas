import { ChevronRight } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";

import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";

export const filterBarClass = "flex flex-wrap items-end gap-3 rounded-3xl bg-muted p-4 sm:px-5";

export const recordListClass = "divide-y divide-border overflow-hidden rounded-3xl border border-border bg-card";

export const recordRowClass = "group/row relative flex items-center gap-3 px-4 py-3.5 text-sm transition-colors hover:bg-muted/60 sm:gap-4 sm:px-5 sm:*:data-[slot=badge]:min-w-18 sm:*:data-[slot=badge]:justify-center";

export const recordInnerLinkClass = "relative z-10 rounded-sm break-words text-foreground underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

export function RecordLink({ href, label, scroll, children }: { href: string; label?: string; scroll?: boolean; children: ReactNode }) {
  return (
    <Link
      aria-label={label}
      className="flex min-h-11 shrink-0 items-center gap-1 text-sm font-medium text-muted-foreground no-underline after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
      href={href}
      prefetch={false}
      scroll={scroll}
    >
      <span className="sr-only">{children}</span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 transition-transform duration-200 ease-out group-hover/row:translate-x-0.5 group-hover/row:text-foreground motion-reduce:transition-none" />
    </Link>
  );
}

export function InitialsMark({ name }: { name: string }) {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const initials = [words[0], words.length > 1 ? words.at(-1) : undefined].map((word) => word ? [...word][0] : "").join("").toUpperCase();
  return (
    <span
      aria-hidden="true"
      className="flex size-10 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-foreground/70 before:content-[attr(data-initials)]"
      data-initials={initials}
    />
  );
}

export function DetailCard({ children, className }: { children: ReactNode; className?: string }) {
  return <Card className={cn("gap-5 rounded-3xl p-5 sm:p-6", className)}>{children}</Card>;
}

export function DetailList({ children, className }: { children: ReactNode; className?: string }) {
  return <dl className={cn("grid gap-x-6 gap-y-4 sm:grid-cols-2", className)}>{children}</dl>;
}

export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-sm leading-relaxed font-medium break-words text-foreground">{children}</dd>
    </div>
  );
}

export function ReadOnlyNotice({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-warning-border bg-warning/40 px-4 py-3 text-sm text-warning-foreground">{children}</p>;
}
