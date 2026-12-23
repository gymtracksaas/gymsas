"use client";

import { Fragment, type ReactNode } from "react";
import { Menu } from "lucide-react";

import { ThemeSwitch } from "@/components/theme-switch";
import { Button } from "@/components/ui/button";
import { SheetTrigger } from "@/components/ui/sheet";
import { WorkspaceLink as Link } from "@/components/unsaved-changes";
import { AccountMenu } from "./account-menu";
import { DashboardBrand } from "./dashboard-brand";
import type {
  WorkspaceBreadcrumbItem,
  WorkspaceHeaderMeta,
  WorkspaceHeaderState,
  WorkspaceSiteLabel,
} from "./workspace-header-model";

export interface WorkspaceHeaderProps {
  state: WorkspaceHeaderState;
  headerMeta: WorkspaceHeaderMeta | null;
  bell?: ReactNode;
  organizationName: string;
  roleLabel: string;
  signedInEmail: string | null;
  showSwitchOrganization: boolean;
  organizationCount?: number;
  showMobileMenu: boolean;
}

function BreadcrumbTrail({
  organizationName,
  trail,
}: {
  organizationName: string;
  trail: readonly WorkspaceBreadcrumbItem[];
}) {
  return (
    <nav aria-label="Breadcrumb" className="min-w-0 text-[13px] text-muted-foreground">
      <ol className="flex min-w-0 flex-wrap items-center gap-1.5">
        <li>Gymtrack</li>
        <li aria-hidden="true">/</li>
        <li className="max-w-[14rem] truncate" title={organizationName}>
          {organizationName}
        </li>
        {trail.map((item, index) => {
          const current = index === trail.length - 1;
          return (
            <Fragment key={`${item.label}-${index}`}>
              <li aria-hidden="true">/</li>
              <li
                aria-current={current ? "page" : undefined}
                className={
                  current
                    ? "max-w-[14rem] truncate font-medium text-foreground"
                    : "max-w-[14rem] truncate"
                }
                title={item.label}
              >
                {item.href && !current ? (
                  <Link className="hover:text-foreground" href={item.href} prefetch={false}>
                    {item.label}
                  </Link>
                ) : (
                  item.label
                )}
              </li>
            </Fragment>
          );
        })}
      </ol>
    </nav>
  );
}

function SiteLabelPill({ siteLabel }: { siteLabel: WorkspaceSiteLabel }) {
  if (siteLabel.kind === "single") {
    return (
      <div
        className="inline-flex h-9 max-w-full items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm"
        title={`${siteLabel.name} (${siteLabel.timezone})`}
      >
        <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
        <span className="max-w-[12rem] truncate font-medium">{siteLabel.name}</span>
        <span className="hidden max-w-[10rem] truncate text-muted-foreground xl:inline">
          {siteLabel.timezone}
        </span>
      </div>
    );
  }
  return (
    <div
      className="inline-flex h-9 max-w-full items-center rounded-lg border border-border bg-card px-3 text-sm font-medium"
      title={siteLabel.summary}
    >
      <span className="truncate">{siteLabel.summary}</span>
    </div>
  );
}

export function WorkspaceHeader({
  state,
  headerMeta,
  bell,
  organizationName,
  roleLabel,
  signedInEmail,
  showSwitchOrganization,
  organizationCount,
  showMobileMenu,
}: WorkspaceHeaderProps) {
  const verified = state === "verified";
  const trail = headerMeta?.trail ?? [];
  const siteLabel = verified ? (headerMeta?.siteLabel ?? null) : null;

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background">
      <div className="flex min-h-14 max-w-[90rem] items-center justify-between gap-2 px-3 sm:px-6 lg:min-h-[72px] lg:gap-4 lg:px-8 lg:py-3">
        <div className="min-w-0 shrink-0 lg:hidden">
          <DashboardBrand />
        </div>

        <div className="hidden min-w-0 flex-1 lg:block">
          {verified ? (
            <BreadcrumbTrail organizationName={organizationName} trail={trail} />
          ) : state === "checking" ? (
            <div
              aria-hidden="true"
              className="h-3 w-56 max-w-full animate-pulse rounded bg-muted/60 motion-reduce:animate-none"
            />
          ) : null}
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-1 lg:gap-2">
          {siteLabel ? (
            <div className="hidden min-w-0 lg:flex">
              <SiteLabelPill siteLabel={siteLabel} />
            </div>
          ) : null}
          {verified ? bell : null}
          <ThemeSwitch />
          <AccountMenu
            organizationCount={organizationCount}
            organizationName={organizationName}
            roleLabel={roleLabel}
            showSwitchOrganization={showSwitchOrganization}
            signedInEmail={signedInEmail}
            state={state}
          />
          {showMobileMenu ? (
            <div className="lg:hidden">
              <SheetTrigger asChild>
                <Button
                  aria-label="Open navigation"
                  className="focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
                  size="icon-operational"
                  type="button"
                  variant="outline"
                >
                  <Menu aria-hidden="true" />
                </Button>
              </SheetTrigger>
            </div>
          ) : null}
        </div>
      </div>

      {verified || state === "checking" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-4 py-2.5 sm:px-6 lg:hidden">
          {verified ? (
            <>
              <BreadcrumbTrail organizationName={organizationName} trail={trail} />
              {siteLabel ? <SiteLabelPill siteLabel={siteLabel} /> : null}
            </>
          ) : (
            <div
              aria-hidden="true"
              className="h-3 w-48 max-w-full animate-pulse rounded bg-muted/60 motion-reduce:animate-none"
            />
          )}
        </div>
      ) : null}
    </header>
  );
}
