import Link from "next/link";

import { DashboardNavIcon, type DashboardNavKey } from "../dashboard-navigation";

export function QuickAccessTile({
  href,
  label,
  navKey,
}: {
  href: string;
  label: string;
  navKey: DashboardNavKey;
}) {
  return (
    <Link
      className="group flex min-h-11 items-center gap-2 rounded-2xl border border-border bg-card px-3 py-2 transition-colors hover:border-foreground/20 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
      href={href}
      prefetch={false}
    >
      <span className="flex size-7 shrink-0 items-center justify-center rounded-xl border border-border bg-muted text-primary">
        <DashboardNavIcon navKey={navKey} />
      </span>
      <span className="min-w-0 flex-1 text-sm font-semibold break-words">{label}</span>
    </Link>
  );
}
