"use client";

import Image from "next/image";
import { useRef, useState } from "react";
import { Building2, KeyRound, LogOut, UserRound } from "lucide-react";
import { DropdownMenu } from "radix-ui";

import { Button } from "@/components/ui/button";
import { PersonalProfileDialog } from "@/components/personal-profile-dialog";
import { WorkspaceLink as Link } from "@/components/unsaved-changes";
import { accountInitials, type WorkspaceHeaderState } from "./workspace-header-model";

const MENU_ITEM_CLASS =
  "flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium text-foreground no-underline outline-none transition-colors hover:bg-muted focus:bg-muted data-[highlighted]:bg-muted";

export interface AccountMenuProps {
  state: WorkspaceHeaderState;
  signedInEmail: string | null;
  ownPhotoVersion?: string;
  roleLabel: string;
  organizationName: string;
  showSwitchOrganization: boolean;
  organizationCount?: number;
}

export function AccountMenu({
  state,
  signedInEmail,
  ownPhotoVersion,
  roleLabel,
  organizationName,
  showSwitchOrganization,
  organizationCount,
}: AccountMenuProps) {
  const logoutFormRef = useRef<HTMLFormElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [failedPhoto, setFailedPhoto] = useState<string | null>(null);
  const [profileOpen, setProfileOpen] = useState(false);
  const [changedPhoto, setChangedPhoto] = useState<{ email: string | null; source: string | undefined; version: string | null } | null>(null);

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
  const currentPhotoVersion = changedPhoto?.email === signedInEmail && changedPhoto.source === ownPhotoVersion
    ? changedPhoto.version : ownPhotoVersion;
  const photoUrl = currentPhotoVersion && currentPhotoVersion !== failedPhoto ? `/api/profile-photos/me?v=${encodeURIComponent(currentPhotoVersion)}` : null;
  const switchLabel =
    organizationCount && organizationCount > 1
      ? `Changer d’organisation (${organizationCount})`
      : "Changer d’organisation";

  return (
    <>
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <Button
          aria-label="Menu du compte"
          className="group inline-flex size-11 shrink-0 items-center justify-center rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          type="button"
          variant="unstyled"
          ref={triggerRef}
        >
          <span
            aria-hidden="true"
            className="relative flex size-[34px] shrink-0 items-center justify-center overflow-hidden rounded-full bg-success text-xs font-bold text-success-foreground"
          >
            {photoUrl ? (
              <Image
                alt=""
                className="object-cover"
                fill
                key={photoUrl}
                onError={() => setFailedPhoto(currentPhotoVersion ?? null)}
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

          <DropdownMenu.Item className={MENU_ITEM_CLASS} onSelect={() => setProfileOpen(true)}>
            <UserRound aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span>Mon profil</span>
          </DropdownMenu.Item>

          {showSwitchOrganization ? (
            <DropdownMenu.Item asChild className={MENU_ITEM_CLASS}>
              <Link href="/select-organization" prefetch={false}>
                <Building2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{switchLabel}</span>
              </Link>
            </DropdownMenu.Item>
          ) : null}

          <DropdownMenu.Item asChild className={MENU_ITEM_CLASS}>
            <Link href="/forgot-password?intent=change" prefetch={false}>
              <KeyRound aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span>Changer le mot de passe</span>
            </Link>
          </DropdownMenu.Item>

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
    <PersonalProfileDialog
      email={signedInEmail ?? "Compte Gymtrack"}
      photoVersion={currentPhotoVersion ?? null}
      onPhotoVersionChange={(version) => setChangedPhoto({ email: signedInEmail, source: ownPhotoVersion, version })}
      open={profileOpen}
      onOpenChange={setProfileOpen}
      onCloseAutoFocus={(event) => { event.preventDefault(); triggerRef.current?.focus(); }}
    />
    </>
  );
}
