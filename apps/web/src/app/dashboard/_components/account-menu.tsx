"use client";

import Image from "next/image";
import { useRef, useSyncExternalStore } from "react";
import { Building2, LogOut, UserRound } from "lucide-react";
import { DropdownMenu } from "radix-ui";

import { Button } from "@/components/ui/button";
import { WorkspaceLink as Link } from "@/components/unsaved-changes";
import {
  clearOwnProfilePhotoHint,
  readOwnProfilePhotoHint,
  subscribeOwnProfilePhotoHint,
} from "./own-profile-photo-hint";
import { accountInitials, type WorkspaceHeaderState } from "./workspace-header-model";

const MENU_ITEM_CLASS =
  "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-foreground no-underline outline-none transition-colors hover:bg-muted focus:bg-muted data-[highlighted]:bg-muted";

export interface AccountMenuProps {
  state: WorkspaceHeaderState;
  signedInEmail: string | null;
  roleLabel: string;
  organizationName: string;
  showSwitchOrganization: boolean;
  organizationCount?: number;
}

export function AccountMenu({
  state,
  signedInEmail,
  roleLabel,
  organizationName,
  showSwitchOrganization,
  organizationCount,
}: AccountMenuProps) {
  const logoutFormRef = useRef<HTMLFormElement>(null);
  const ownPhotoVersion = useSyncExternalStore(
    subscribeOwnProfilePhotoHint,
    () => (state === "verified" ? readOwnProfilePhotoHint(signedInEmail) : null),
    () => null,
  );

  if (state === "checking") {
    return (
      <div
        aria-hidden="true"
        data-account-placeholder="true"
        className="inline-flex size-11 shrink-0 items-center justify-center"
      >
        <span className="size-[34px] animate-pulse rounded-full bg-muted motion-reduce:animate-none" />
      </div>
    );
  }

  if (state === "cleared") {
    return (
      <form action="/logout" method="POST">
        <Button
          aria-label="Se déconnecter"
          className="min-h-11 min-w-11 px-2.5 sm:px-3"
          size="operational"
          type="submit"
          variant="outline"
        >
          <LogOut aria-hidden="true" className="size-4 shrink-0" />
          <span className="hidden sm:inline">Se déconnecter</span>
        </Button>
      </form>
    );
  }

  const initials = accountInitials(signedInEmail);
  const photoUrl = ownPhotoVersion ? `/api/profile-photos/me?v=${encodeURIComponent(ownPhotoVersion)}` : null;
  const switchLabel =
    organizationCount && organizationCount > 1
      ? `Changer d’organisation (${organizationCount})`
      : "Changer d’organisation";

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          aria-label="Menu du compte"
          className="group inline-flex size-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          type="button"
          variant="unstyled"
        >
          <span
            aria-hidden="true"
            className="relative flex size-[34px] shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-success text-xs font-bold text-primary shadow-xs transition-colors group-hover:border-primary/40"
          >
            {photoUrl ? (
              <Image
                alt=""
                className="object-cover"
                fill
                key={photoUrl}
                onError={() => clearOwnProfilePhotoHint(signedInEmail)}
                sizes="34px"
                src={photoUrl}
                unoptimized
              />
            ) : (
              initials
            )}
          </span>
        </Button>
      </DropdownMenu.Trigger>

      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          collisionPadding={12}
          sideOffset={8}
          className="z-50 w-72 max-w-[calc(100vw-1.5rem)] rounded-xl border border-border bg-card p-1.5 text-card-foreground shadow-xl"
        >
          <div className="px-2.5 py-2">
            <p
              className="truncate text-sm font-semibold text-foreground"
              title={signedInEmail ?? undefined}
            >
              {signedInEmail ?? "Ce compte Gymtrack"}
            </p>
            {roleLabel ? (
              <p
                className="mt-0.5 truncate text-xs text-muted-foreground"
                title={roleLabel}
              >
                {roleLabel}
              </p>
            ) : null}
            {organizationName ? (
              <p
                className="mt-0.5 truncate text-xs text-muted-foreground"
                title={organizationName}
              >
                {organizationName}
              </p>
            ) : null}
          </div>

          <DropdownMenu.Separator className="my-1 h-px bg-border" />

          <DropdownMenu.Item asChild className={MENU_ITEM_CLASS}>
            <Link href="/profile" prefetch={false}>
              <UserRound aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span>Mon profil</span>
            </Link>
          </DropdownMenu.Item>

          {showSwitchOrganization ? (
            <DropdownMenu.Item asChild className={MENU_ITEM_CLASS}>
              <Link href="/select-organization" prefetch={false}>
                <Building2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{switchLabel}</span>
              </Link>
            </DropdownMenu.Item>
          ) : null}

          <form ref={logoutFormRef} action="/logout" method="POST" className="contents">
            <DropdownMenu.Item
              className={MENU_ITEM_CLASS}
              onSelect={(event) => {
                event.preventDefault();
                logoutFormRef.current?.requestSubmit();
              }}
            >
              <LogOut aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span>Se déconnecter</span>
            </DropdownMenu.Item>
          </form>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
