"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import Link, { useLinkStatus } from "next/link";
import { LogOut, Menu, PanelLeft, PanelLeftClose, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { ThemeSwitch } from "@/components/theme-switch";
import { cn } from "@/lib/utils";
import {
  DashboardNavIcon,
  type DashboardNavItem,
  type DashboardNavKey,
  type DashboardNavigation,
} from "./dashboard-navigation";

/**
 * Dashboard-only frame: the desktop sidebar, its collapse control and the
 * mobile navigation drawer.
 *
 * Everything here is presentation. The item list arrives already filtered from
 * the server page (same source as the quick-access strip), the organization was
 * verified server-side, and sign-out stays a POST form. No server credential or
 * transport module is reachable from this bundle.
 */

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

const SIDEBAR_STORAGE_KEY = "gymtrack-sidebar-collapsed";
const SIDEBAR_CHANGE_EVENT = "gymtrack-sidebar-change";
let sessionPreference: boolean | undefined;

function subscribeSidebar(onChange: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === SIDEBAR_STORAGE_KEY || event.key === null) onChange();
  }

  window.addEventListener("storage", onStorage);
  window.addEventListener(SIDEBAR_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(SIDEBAR_CHANGE_EVENT, onChange);
  };
}

function sidebarCollapsed() {
  if (sessionPreference !== undefined) return sessionPreference;
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function toggleSidebar() {
  const collapsed = !sidebarCollapsed();
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, String(collapsed));
    sessionPreference = undefined;
  } catch {
    sessionPreference = collapsed;
  }
  window.dispatchEvent(new Event(SIDEBAR_CHANGE_EVENT));
}

export function DashboardFrame({
  activeKey = "dashboard",
  navigation,
  neutral = false,
  organizationName,
  roleLabel,
  signedInEmail,
}: {
  activeKey?: DashboardNavKey;
  navigation: DashboardNavigation;
  /** No verified projection yet: keep the frame, show no identity or links. */
  neutral?: boolean;
  organizationName: string;
  roleLabel: string;
  signedInEmail: string | null;
}) {
  const collapsed = useSyncExternalStore(subscribeSidebar, sidebarCollapsed, () => false);
  const [mobileOpen, setMobileOpen] = useState(false);

  useEffect(() => {
    if (!mobileOpen) return;
    const desktop = window.matchMedia("(min-width: 64rem)");
    const closeOnDesktop = () => { if (desktop.matches) setMobileOpen(false); };
    desktop.addEventListener("change", closeOnDesktop);
    return () => desktop.removeEventListener("change", closeOnDesktop);
  }, [mobileOpen]);

  const closeDialog = () => setMobileOpen(false);

  return (
    <>
      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <header className="sticky top-0 z-30 flex min-h-14 items-center justify-between gap-3 border-b border-border bg-background px-4 lg:hidden">
          <Brand />
          <div className="ml-auto flex items-center gap-1">
            <ThemeSwitch />
            <SheetTrigger asChild>
              <Button
                aria-label="Open navigation"
                className={cn("focus-visible:ring-ring", FOCUS_RING)}
                size="icon-operational"
                type="button"
                variant="outline"
              >
                <Menu aria-hidden="true" />
              </Button>
            </SheetTrigger>
          </div>
        </header>
        <SheetContent aria-describedby={undefined} className="p-4">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <SidebarPanel
            activeKey={activeKey}
            collapsed={false}
            navigation={navigation}
            neutral={neutral}
            onClose={closeDialog}
            onNavigate={closeDialog}
            organizationName={organizationName}
            roleLabel={roleLabel}
            signedInEmail={signedInEmail}
          />
        </SheetContent>
      </Sheet>

      <aside
        aria-label="Workspace sidebar"
        className={cn(
          "hidden shrink-0 flex-col border-r border-border bg-card/40 lg:sticky lg:top-0 lg:flex lg:h-screen",
          collapsed ? "w-[76px] p-3" : "w-[248px] p-4",
        )}
      >
        <SidebarPanel
          activeKey={activeKey}
          collapsed={collapsed}
          navigation={navigation}
          neutral={neutral}
          onToggleCollapse={toggleSidebar}
          organizationName={organizationName}
          roleLabel={roleLabel}
          signedInEmail={signedInEmail}
        />
      </aside>

    </>
  );
}

function SidebarPanel({
  activeKey,
  collapsed,
  navigation,
  neutral,
  onClose,
  onNavigate,
  onToggleCollapse,
  organizationName,
  roleLabel,
  signedInEmail,
}: {
  activeKey: DashboardNavKey;
  collapsed: boolean;
  navigation: DashboardNavigation;
  neutral: boolean;
  onClose?: () => void;
  onNavigate?: () => void;
  onToggleCollapse?: () => void;
  organizationName: string;
  roleLabel: string;
  signedInEmail: string | null;
}) {
  const initials = signedInEmail ? signedInEmail.slice(0, 2).toUpperCase() : "GT";

  return (
    <div className="flex h-full min-h-0 flex-col gap-6">
      <div className={cn("flex items-center", collapsed ? "flex-col gap-1" : "gap-1")}>
        {collapsed ? null : <div className="mr-auto"><Brand /></div>}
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
          <span className="sr-only">{organizationName} — Staff workspace</span>
        </div>
      ) : (
        <div className="flex min-h-14 items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2.5">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-[10px] border border-border bg-muted">
            <BuildingMark />
          </span>
          <span className="min-w-0">
            <span className="line-clamp-2 text-sm font-semibold break-words" title={organizationName}>
              {organizationName}
            </span>
            <span className="mt-0.5 block text-xs text-muted-foreground">Staff workspace</span>
          </span>
        </div>
      )}

      <div className="flex flex-col gap-4">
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
          <form action="/logout" method="POST">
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

function Brand() {
  return (
    <div className="flex min-w-0 items-center gap-2.5">
      <span
        aria-hidden="true"
        className="flex size-[30px] shrink-0 items-center justify-center rounded-[9px] bg-primary text-[15px] font-extrabold text-primary-foreground"
      >
        G
      </span>
      <span className="text-[17px] font-bold tracking-tight">Gymtrack</span>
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

/**
 * Inline pending cue for one sidebar destination.
 *
 * `useLinkStatus` only reports the Link it is rendered inside. The dot is
 * decorative and absolutely positioned, so it cannot shift the label, change
 * the accessible name or act as a control. The short CSS delay prevents a
 * flash on fast/prefetched transitions; the effective pending state clears
 * automatically when the navigation completes, fails or is superseded.
 */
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
      onClick={onNavigate}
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
