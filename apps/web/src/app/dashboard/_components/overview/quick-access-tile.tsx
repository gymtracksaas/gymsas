import Link from "next/link";
import { ChevronRight } from "lucide-react";

import { DashboardNavIcon, type DashboardNavKey } from "../dashboard-navigation";

export function QuickAccessTile({
  href,
  label,
  navKey,
  compact = false,
}: {
  href: string;
  label: string;
  navKey: DashboardNavKey;
  compact?: boolean;
}) {
  return (
    <Link
      className={`group flex items-center rounded-2xl border border-border bg-card transition-colors ${
        compact ? "min-h-11 gap-2 px-3 py-2" : "min-h-[60px] gap-3 px-3.5 py-3"
      } hover:border-foreground/20 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none`}
      href={href}
      prefetch={false}
    >
      <span
        className={`flex shrink-0 items-center justify-center rounded-xl border border-border bg-muted text-primary ${
          compact ? "size-7" : "size-9"
        }`}
      >
        <DashboardNavIcon navKey={navKey} />
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{label}</span>
      {compact ? null : <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
    </Link>
  );
}
