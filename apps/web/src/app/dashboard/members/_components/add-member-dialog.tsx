"use client";

import { useState, type ReactNode } from "react";
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTrigger, focusFirstField } from "@/components/ui/dialog";

import { Button } from "@/components/ui/button";
import { DiscardChangesDialog, UnsavedChangesProvider, useUnsavedChanges } from "@/components/unsaved-changes";
import { FormOutcome } from "../../_components/form-outcome";

export function AddMemberDialog({
  secondary,
  organizationName,
  children,
}: {
  secondary?: boolean;
  organizationName: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const guard = useUnsavedChanges();

  return (
    <UnsavedChangesProvider guard={guard}>
      <Dialog open={open} onOpenChange={(next) => { if (next) setOpen(true); else guard.run(() => setOpen(false)); }}>
        <DialogTrigger asChild>
          <Button
            className="h-11 w-full px-4 sm:w-auto"
            variant={secondary ? "outline" : "default"}
            type="button"
          >
            Ajouter un membre
          </Button>
        </DialogTrigger>
        <DialogContent
          onFocusOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={focusFirstField}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <FormOutcome dismiss={() => setOpen(false)} onView={() => setOpen(false)}>{confirmation => confirmation ?? <>
            <DialogHeader
              closeLabel="Fermer la fenêtre d’ajout de membre"
              description={<>Créez un membre dans {organizationName}, sur l’un de vos sites autorisés.</>}
              title="Ajouter un membre"
            />

            <div className="mt-2">{children}</div>

            <div className="mt-2">
              <DialogClose asChild>
                <Button className="h-11 w-full" type="button" variant="outline">
                  Annuler
                </Button>
              </DialogClose>
            </div>
          </>}</FormOutcome>
          <DiscardChangesDialog guard={guard} />
        </DialogContent>
      </Dialog>
    </UnsavedChangesProvider>
  );
}
