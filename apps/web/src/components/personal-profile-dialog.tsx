"use client";

import { useState, type ReactNode } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { ProfilePhoto } from "@/app/dashboard/_components/profile-photo";

export function PersonalProfileDialog({ email, photoVersion, onPhotoVersionChange, open, onOpenChange, onCloseAutoFocus, children }: {
  email: string;
  photoVersion?: string | null;
  onPhotoVersionChange?: (version: string | null) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  onCloseAutoFocus?: (event: Event) => void;
  children?: ReactNode;
}) {
  const [change, setChange] = useState<{
    email: string;
    source: typeof photoVersion;
    version: string | null;
  } | null>(null);
  const version = change?.email === email && change.source === photoVersion ? change.version : photoVersion;

  return <Dialog open={open} onOpenChange={onOpenChange}>
    {children ? <DialogTrigger asChild>{children}</DialogTrigger> : null}
    <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
      <div className="flex items-start justify-between gap-4">
        <div>
          <DialogTitle className="text-xl font-semibold">Mon profil</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-muted-foreground">
            Gérez la photo associée à votre compte.
          </DialogDescription>
        </div>
        <DialogClose asChild>
          <Button aria-label="Fermer le profil" className="min-h-11 min-w-11 shrink-0" size="icon-operational" type="button" variant="ghost">
            <X aria-hidden="true" className="size-4" />
          </Button>
        </DialogClose>
      </div>
      <div className="mt-6">
        <ProfilePhoto
          editable
          kind="me"
          label={email}
          photoVersion={version}
          onVersionChange={onPhotoVersionChange ?? ((next) => setChange({ email, source: photoVersion, version: next }))}
        />
      </div>
      <div className="mt-6 border-t border-border pt-4">
        <p className="text-xs font-medium text-muted-foreground">Adresse e-mail</p>
        <p className="mt-1 break-all text-sm">{email}</p>
      </div>
    </DialogContent>
  </Dialog>;
}
