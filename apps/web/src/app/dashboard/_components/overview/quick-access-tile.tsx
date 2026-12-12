import { ChevronRight } from "lucide-react";

import { IntentPrefetchLink } from "@/components/intent-prefetch-link";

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
    <IntentPrefetchLink
      className="group flex min-h-[60px] items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-3 transition-colors hover:border-foreground/20 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
      href={href}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted text-primary">
        <DashboardNavIcon navKey={navKey} />
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{label}</span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </IntentPrefetchLink>
  );
}
