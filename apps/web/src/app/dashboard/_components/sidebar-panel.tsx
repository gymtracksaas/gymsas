import Link, { useLinkStatus } from "next/link";
import { useState, type ComponentProps, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { isSamePageNavigation } from "@/lib/unsaved-changes";
import { X } from "lucide-react";
import { Slot } from "radix-ui";

import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  DashboardNavIcon,
  type DashboardNavItem,
  type DashboardNavKey,
  type DashboardNavigation,
} from "./dashboard-navigation";
import { DashboardBrand } from "./dashboard-brand";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

export interface SidebarPanelProps {
  activeKey: DashboardNavKey;
  navigation: DashboardNavigation;
  neutral: boolean;
  organizationName: string;
  roleLabel: string;
  siteSummary: string | null;
}

export function SidebarPanel({
  activeKey,
  collapsed,
  navigation,
  neutral,
  onClose,
  onNavigate,
  organizationName,
  roleLabel,
  siteSummary,
}: SidebarPanelProps & {
  collapsed: boolean;
  onClose?: () => void;
  onNavigate?: () => void;
}) {
  return (
    <TooltipProvider delayDuration={0} disableHoverableContent skipDelayDuration={0}>
    <div className="flex h-full min-h-0 flex-col gap-5">
      <div className={cn("flex h-14 shrink-0 items-center lg:h-16", collapsed ? "justify-center" : "justify-between pl-2")}>
        <DashboardBrand compact={collapsed} />
        {onClose ? (
          <Button
            aria-label="Fermer le menu"
            className={cn("focus-visible:ring-ring", FOCUS_RING)}
            onClick={onClose}
            size="icon-operational"
            type="button"
            variant="ghost"
          >
            <X aria-hidden="true" />
          </Button>
        ) : null}
      </div>

      {neutral ? (
        <div aria-hidden="true" className={cn("flex min-h-12 items-center gap-3", collapsed ? "justify-center" : "px-2")}>
          <div className="size-9 shrink-0 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
          <div className={cn("flex min-w-0 flex-1 flex-col gap-2", collapsed && "hidden")}>
            <div className="h-3 w-28 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
            <div className="h-2.5 w-20 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          </div>
        </div>
      ) : (
        <div className={cn("flex min-h-12 items-center gap-3", collapsed ? "justify-center" : "px-2")}>
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-card">
            <BuildingMark />
          </span>
          <div className={collapsed ? "sr-only" : "min-w-0 flex-1"}>
            <p className="line-clamp-2 text-sm leading-snug font-semibold break-words">{organizationName}</p>
            <p className="mt-0.5 text-xs break-words text-muted-foreground">
              {[roleLabel || "Équipe", siteSummary].filter(Boolean).join(" · ")}
            </p>
          </div>
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain">
        {neutral ? (
          <div aria-hidden="true" className="flex flex-col gap-2 px-3">
            <div className="h-2.5 w-16 animate-pulse rounded bg-muted motion-reduce:animate-none" />
            <div className="h-10 w-full animate-pulse rounded-[10px] bg-muted motion-reduce:animate-none" />
            <div className="h-10 w-full animate-pulse rounded-[10px] bg-muted motion-reduce:animate-none" />
            <div className="h-10 w-full animate-pulse rounded-[10px] bg-muted motion-reduce:animate-none" />
          </div>
        ) : null}
        {neutral ? null : navigation.groups.map((group) => (
          <div key={group.id}>
            <p
              className={cn(
                "px-3 pb-1.5 text-xs font-medium text-muted-foreground",
                collapsed && "hidden",
              )}
            >
              {group.label}
            </p>
            <nav aria-label={group.label} className="flex flex-col gap-0.5">
              {group.items.map((item) => (
                <SidebarLink
                  active={item.key === activeKey}
                  collapsed={collapsed}
                  item={item}
                  key={item.key}
                  onNavigate={onNavigate}
                />
              ))}
            </nav>
          </div>
        ))}
      </div>
    </div>
    </TooltipProvider>
  );
}

function BuildingMark() {
  return (
    <svg
      aria-hidden="true"
      className="size-[18px]"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.7"
      viewBox="0 0 24 24"
    >
      <path d="M4 21V5a1 1 0 0 1 1-1h8a1 1 0 0 1 1 1v16M14 9h5a1 1 0 0 1 1 1v11M2 21h20M8 8h2M8 12h2M8 16h2" />
    </svg>
  );
}

function LinkPendingIndicator() {
  const { pending } = useLinkStatus();
  return (
    <span
      aria-hidden="true"
      data-pending-indicator="true"
      className={cn(
        "pointer-events-none absolute top-1/2 right-2 size-1.5 -translate-y-1/2 rounded-full bg-primary transition-opacity duration-150 motion-reduce:transition-none",
        pending ? "opacity-100 delay-100" : "opacity-0 delay-0",
      )}
    />
  );
}

function useGuardedNavigation(href: string) {
  const guard = useSurroundingUnsavedChanges();
  const router = useRouter();
  return (event: { preventDefault: () => void }) => {
    if (guard && !isSamePageNavigation(href, window.location.href) && guard.isChanged()) {
      event.preventDefault();
      guard.run(() => router.push(href));
    }
  };
}

export function PhoneNavigation({ activeKey, items }: { activeKey: DashboardNavKey; items: readonly DashboardNavItem[] }) {
  return (
    <nav
      aria-label="Pages du quotidien"
      className="fixed inset-x-0 bottom-0 z-30 flex border-t border-border bg-card px-1 pb-[env(safe-area-inset-bottom)] lg:hidden"
    >
      {items.map((item) => (
        <PhoneLink active={item.key === activeKey} item={item} key={item.key} />
      ))}
    </nav>
  );
}

function PhoneLink({ active, item }: { active: boolean; item: DashboardNavItem }) {
  const guardNavigation = useGuardedNavigation(item.href);
  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex min-h-16 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-lg text-[11px] font-medium no-underline transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset",
        active ? "text-foreground" : "text-muted-foreground",
      )}
      href={item.href}
      onNavigate={guardNavigation}
      prefetch={false}
    >
      <span className={cn("flex h-7 w-12 items-center justify-center rounded-full transition-colors", active && "bg-success text-success-foreground")}>
        <DashboardNavIcon navKey={item.key} />
      </span>
      <span className="max-w-full truncate px-0.5">{item.label}</span>
      <LinkPendingIndicator />
    </Link>
  );
}

function SidebarLink({
  active,
  collapsed,
  item,
  onNavigate,
}: {
  active: boolean;
  collapsed: boolean;
  item: DashboardNavItem;
  onNavigate?: () => void;
}) {
  const guardNavigation = useGuardedNavigation(item.href);
  return (
    <CollapsedName enabled={collapsed} label={item.label}>
    <Link
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium no-underline transition-colors lg:min-h-10",
        FOCUS_RING,
        active
          ? "bg-card font-semibold text-foreground dark:bg-foreground/10"
          : "text-muted-foreground hover:bg-foreground/5 hover:text-foreground",
        collapsed && "justify-center px-0",
      )}
      href={item.href}
      prefetch={false}
      onClick={(event) => {
        if (event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          onNavigate?.();
        }
      }}
      onNavigate={(event) => {
        onNavigate?.();
        guardNavigation(event);
      }}
    >
      <DashboardNavIcon
        className={cn("shrink-0", active ? "text-focal-accent" : undefined)}
        navKey={item.key}
      />
      <span className={cn("truncate", collapsed && "sr-only")}>{item.label}</span>
      <LinkPendingIndicator />
    </Link>
    </CollapsedName>
  );
}

function Undescribed(props: ComponentProps<typeof Slot.Root>) {
  return <Slot.Root {...props} aria-describedby={undefined} />;
}

function CollapsedName({
  children,
  enabled,
  label,
}: {
  children: ReactNode;
  enabled: boolean;
  label: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Tooltip onOpenChange={setOpen} open={enabled && open}>
      <TooltipTrigger asChild>
        <Undescribed>{children}</Undescribed>
      </TooltipTrigger>
      {enabled ? (
        <TooltipContent aria-hidden="true" side="right">
          {label}
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}
