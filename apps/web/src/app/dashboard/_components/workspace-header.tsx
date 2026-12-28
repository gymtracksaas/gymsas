"use client";

import type { ReactNode } from "react";
import { Menu, PanelLeft, PanelLeftClose } from "lucide-react";

import { ThemeSwitch } from "@/components/theme-switch";
import { Button } from "@/components/ui/button";
import { SheetTrigger } from "@/components/ui/sheet";
import { AccountMenu } from "./account-menu";
import { DashboardBrand } from "./dashboard-brand";
import { HeaderMemberSearch, PhoneMemberSearch } from "./member-search/header-member-search";
import type { MemberSearchWorkspace } from "./member-search/member-search-results";
import type { WorkspaceHeaderState } from "./workspace-header-model";

export interface WorkspaceHeaderProps {
  state: WorkspaceHeaderState;
  memberSearch: MemberSearchWorkspace | null;
  sidebarCollapsed: boolean;
  onToggleSidebar: () => void;
  bell?: ReactNode;
  organizationName: string;
  roleLabel: string;
  signedInEmail: string | null;
  ownPhotoVersion?: string;
  showSwitchOrganization: boolean;
  organizationCount?: number;
  showMobileMenu: boolean;
}

export function WorkspaceHeader({
  state,
  memberSearch,
  sidebarCollapsed,
  onToggleSidebar,
  bell,
  organizationName,
  roleLabel,
  signedInEmail,
  ownPhotoVersion,
  showSwitchOrganization,
  organizationCount,
  showMobileMenu,
}: WorkspaceHeaderProps) {
  const verified = state === "verified";
  const search = verified ? memberSearch : null;

  return (
    <header className="sticky top-0 z-30 bg-sidebar after:pointer-events-none after:absolute after:inset-x-0 after:top-full after:h-6 after:sheet-corners">
      <div className="flex h-14 items-center gap-2 px-3 sm:px-6 lg:h-16 lg:gap-3 lg:pr-4 lg:pl-2">
        <div className="flex min-w-0 shrink-0 items-center lg:hidden">
          <DashboardBrand />
        </div>
        <Button
          aria-expanded={!sidebarCollapsed}
          aria-label={sidebarCollapsed ? "Déplier le menu" : "Replier le menu"}
          className="hidden text-muted-foreground aria-expanded:bg-transparent aria-expanded:hover:bg-foreground/5 hover:bg-foreground/5 hover:text-foreground lg:inline-flex"
          onClick={onToggleSidebar}
          size="icon-standard"
          type="button"
          variant="ghost"
        >
          {sidebarCollapsed ? <PanelLeft aria-hidden="true" /> : <PanelLeftClose aria-hidden="true" />}
        </Button>
        {search ? <HeaderMemberSearch key={search.messages.organizationId} workspace={search} /> : null}

        <div className="ml-auto flex shrink-0 items-center gap-1 lg:gap-2">
          {search ? <PhoneMemberSearch key={search.messages.organizationId} workspace={search} /> : null}
          {verified ? bell : null}
          <ThemeSwitch />
          <AccountMenu
            organizationCount={organizationCount}
            organizationName={organizationName}
            roleLabel={roleLabel}
            showSwitchOrganization={showSwitchOrganization}
            signedInEmail={signedInEmail}
            ownPhotoVersion={ownPhotoVersion}
            state={state}
          />
          {showMobileMenu ? (
            <div className="lg:hidden">
              <SheetTrigger asChild>
                <Button
                  aria-label="Ouvrir le menu"
                  size="icon-operational"
                  type="button"
                  variant="ghost"
                >
                  <Menu aria-hidden="true" />
                </Button>
              </SheetTrigger>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}
