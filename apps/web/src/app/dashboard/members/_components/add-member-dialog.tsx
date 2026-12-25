"use client";

import { useRef, useState, type ReactNode } from "react";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DiscardChangesDialog, UnsavedChangesProvider, useUnsavedChanges } from "@/components/unsaved-changes";
import { cn } from "@/lib/utils";

const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background";

/**
 * Add member dialog for the Members list.
 *
 * This is presentation only: the server page supplies the already-authorized
 * consent (canCreateMember), the verified organization id, the authorized site
 * options and the existing Server Action via the MemberForm child. Opening the
 * dialog performs no request. The form fields, names and action are the same
 * implementation used by the direct /dashboard/members/new fallback.
 *
 * Radix Dialog supplies modal focus containment, Escape dismissal, background
 * inertness and focus restoration to the trigger. Outside-click dismissal is
 * disabled so an accidental click cannot discard a partially filled form;
 * Cancel and the close button are explicit.
 */
export function AddMemberDialog({
  organizationName,
  children,
}: {
  organizationName: string;
  children: ReactNode;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const guard = useUnsavedChanges();

  return (
    <UnsavedChangesProvider guard={guard}>
      <Dialog open={open} onOpenChange={(next) => { if (next) setOpen(true); else guard.run(() => setOpen(false)); }}>
        <DialogTrigger asChild>
          <Button
            className={cn(
              "h-11 w-full bg-primary px-4 text-primary-foreground hover:bg-primary/90 focus-visible:ring-ring sm:w-auto",
              FOCUS_RING,
            )}
            type="button"
          >
            Ajouter un membre
          </Button>
        </DialogTrigger>
        <DialogContent
          onFocusOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            const firstField = contentRef.current?.querySelector<HTMLElement>("select, input:not([type='hidden'])");
            if (firstField) {
              event.preventDefault();
              firstField.focus();
            }
          }}
          onPointerDownOutside={(event) => event.preventDefault()}
          ref={contentRef}
        >
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <DialogTitle className="text-xl font-semibold tracking-tight">
                Ajouter un membre
              </DialogTitle>
              <DialogDescription className="mt-1 text-sm leading-relaxed text-muted-foreground">
                Créez un membre dans {organizationName}, sur l’un de vos sites autorisés.
              </DialogDescription>
            </div>
            <DialogClose asChild>
              <Button aria-label="Fermer la fenêtre d’ajout de membre" size="icon-operational" type="button" variant="ghost">
                <X aria-hidden="true" />
              </Button>
            </DialogClose>
          </div>

          <div className="mt-5">{children}</div>

          <div className="mt-4 flex justify-end">
            <DialogClose asChild>
              <Button className="h-11 px-4" type="button" variant="outline">
                Annuler
              </Button>
            </DialogClose>
          </div>
          <DiscardChangesDialog guard={guard} />
        </DialogContent>
      </Dialog>
    </UnsavedChangesProvider>
  );
}
