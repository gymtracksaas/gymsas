import Link, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { isSamePageNavigation } from "@/lib/unsaved-changes";
import { LogOut, PanelLeft, PanelLeftClose, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ThemeSwitch } from "@/components/theme-switch";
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
  bell?: React.ReactNode;
  activeKey: DashboardNavKey;
  navigation: DashboardNavigation;
  neutral: boolean;
  organizationName: string;
  roleLabel: string;
  signedInEmail: string | null;
}

export function SidebarPanel({
  activeKey,
  bell,
  collapsed,
  navigation,
  neutral,
  onClose,
  onNavigate,
  onToggleCollapse,
  organizationName,
  roleLabel,
  signedInEmail,
}: SidebarPanelProps & {
  collapsed: boolean;
  onClose?: () => void;
  onNavigate?: () => void;
  onToggleCollapse?: () => void;
}) {
  const unsaved = useSurroundingUnsavedChanges();
  const initials = signedInEmail ? signedInEmail.slice(0, 2).toUpperCase() : "GT";
  const workspaceLabel = roleLabel ? `${roleLabel} workspace` : "Staff workspace";

  return (
    <div className="flex h-full min-h-0 flex-col gap-6">
      <div className={cn("flex items-center", collapsed ? "flex-col gap-1" : "gap-1")}>
        {collapsed ? null : <div className="mr-auto"><DashboardBrand /></div>}
        {collapsed ? bell : null}
        {onToggleCollapse ? <ThemeSwitch /> : null}
        {onToggleCollapse ? (
          <Button
            aria-expanded={!collapsed}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            className={cn("size-9 focus-visible:ring-ring", FOCUS_RING)}
            onClick={onToggleCollapse}
            size="icon-operational"
            type="button"
            variant="ghost"
          >
            {collapsed ? (
              <PanelLeft aria-hidden="true" />
            ) : (
              <PanelLeftClose aria-hidden="true" />
            )}
          </Button>
        ) : null}
        {onClose ? (
          <Button
            aria-label="Close navigation"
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
        <div
          aria-hidden="true"
          className="flex min-h-14 items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5"
        >
          <div className="size-9 shrink-0 animate-pulse rounded-[10px] bg-muted motion-reduce:animate-none" />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="h-3 w-28 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
            <div className="h-2.5 w-20 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          </div>
        </div>
      ) : collapsed ? (
        <div className="flex justify-center rounded-xl border border-border bg-card px-2 py-2.5">
          <BuildingMark />
          <span className="sr-only">{organizationName} — {workspaceLabel}</span>
        </div>
      ) : (
        <div className="flex min-h-14 items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-border bg-muted">
            <BuildingMark />
          </span>
          <span className="min-w-0 flex-1">
            <span className="line-clamp-2 text-sm font-semibold break-words" title={organizationName}>
              {organizationName}
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">{workspaceLabel}</span>
          </span>
          {bell}
        </div>
      )}

      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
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
                "px-3 pb-2 text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase",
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

      <div className="mt-auto flex flex-col gap-2">
        {neutral ? (
          <div
            aria-hidden="true"
            className={cn(
              "flex items-center gap-2.5 rounded-xl border border-border bg-card p-2.5",
              collapsed && "justify-center p-1.5",
            )}
          >
            <div className="size-[34px] shrink-0 animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
            <div className={cn("flex min-w-0 flex-1 flex-col gap-2", collapsed && "sr-only")}>
              <div className="h-3 w-28 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
              <div className="h-2.5 w-16 animate-pulse rounded bg-muted motion-reduce:animate-none" />
            </div>
          </div>
        ) : (
          <div
            className={cn(
              "flex items-center gap-2.5 rounded-xl border border-border bg-card p-2.5",
              collapsed && "justify-center p-1.5",
            )}
          >
            <span
              aria-hidden="true"
              className="flex size-[34px] shrink-0 items-center justify-center rounded-full bg-success text-xs font-bold text-primary"
            >
              {initials}
            </span>
            <span className={cn("min-w-0", collapsed && "sr-only")}>
              <span
                className="block truncate text-[13px] font-semibold"
                title={signedInEmail ?? undefined}
              >
                {signedInEmail ?? "This Gymtrack account"}
              </span>
              <span className="block text-xs text-muted-foreground">{roleLabel}</span>
            </span>
          </div>
        )}

        <nav aria-label="Account" className="flex flex-col gap-0.5">
          {navigation.utilities.map((item) => (
            <SidebarLink
              active={false}
              collapsed={collapsed}
              item={item}
              key={item.key}
              onNavigate={onNavigate}
            />
          ))}
          <form action="/logout" method="POST" onSubmit={() => unsaved?.bypass()}>
            <Button variant="unstyled"
              className={cn(
                "flex min-h-11 w-full items-center gap-3 rounded-[10px] px-3 text-sm font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground lg:min-h-10",
                FOCUS_RING,
                collapsed && "justify-center px-0",
              )}
              type="submit"
            >
              <LogOut aria-hidden="true" className="size-[19px] shrink-0" />
              <span className={cn(collapsed && "sr-only")}>Log out</span>
            </Button>
          </form>
        </nav>
      </div>
    </div>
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
  const guard = useSurroundingUnsavedChanges();
  const router = useRouter();
  return (
    <Link
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex min-h-11 items-center gap-3 rounded-[10px] px-3 text-sm font-medium no-underline transition-colors lg:min-h-10",
        FOCUS_RING,
        active
          ? "bg-muted text-foreground"
          : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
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
        if (guard && !isSamePageNavigation(item.href, window.location.href) && guard.isChanged()) {
          event.preventDefault();
          guard.run(() => router.push(item.href));
        }
      }}
      title={collapsed ? item.label : undefined}
    >
      {active ? (
        <span
          aria-hidden="true"
          className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-primary"
        />
      ) : null}
      <DashboardNavIcon
        className={cn("shrink-0", active ? "text-primary" : undefined)}
        navKey={item.key}
      />
      <span className={cn("truncate", collapsed && "sr-only")}>{item.label}</span>
      <LinkPendingIndicator />
    </Link>
  );
}
