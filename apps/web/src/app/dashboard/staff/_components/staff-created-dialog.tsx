"use client";

import { CheckCircle2, X } from "lucide-react";

import { PRIMARY_ACTION_CLASS, SECONDARY_ACTION_CLASS } from "@/components/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";

export interface CreatedStaffSummary {
  displayName: string;
  email: string;
  roleName: string;
  siteNames: string[];
}

export function StaffCreatedDialog({ created, open, onClose, onCreateAnother }: {
  created: CreatedStaffSummary;
  open: boolean;
  onClose: () => void;
  onCreateAnother: () => void;
}) {
  return (
    <Dialog onOpenChange={(next) => { if (!next) onClose(); }} open={open}>
      <DialogContent onCloseAutoFocus={(event) => event.preventDefault()}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2.5">
            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-success text-success-foreground">
              <CheckCircle2 aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0 space-y-1">
              <DialogTitle className="text-lg font-semibold leading-snug text-foreground">Compte créé</DialogTitle>
              <DialogDescription className="break-words text-sm text-muted-foreground">
                {created.displayName} peut maintenant se connecter à cette salle.
              </DialogDescription>
            </div>
          </div>
          <DialogClose asChild>
            <Button aria-label="Fermer la fenêtre" className="shrink-0" size="icon-operational" type="button" variant="ghost">
              <X aria-hidden="true" className="size-4" />
            </Button>
          </DialogClose>
        </div>

        <dl className="mt-4 grid gap-3 rounded-lg border border-success-border bg-success/40 p-4 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Nom</dt>
            <dd className="mt-1 break-words text-sm text-foreground">{created.displayName}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">E-mail</dt>
            <dd className="mt-1 break-all text-sm text-foreground">{created.email}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Rôle</dt>
            <dd className="mt-1 break-words text-sm text-foreground">{created.roleName}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted-foreground">Sites</dt>
            <dd className="mt-1 break-words text-sm text-foreground">{created.siteNames.length ? created.siteNames.join(", ") : "Aucun accès à un site"}</dd>
          </div>
        </dl>

        <p className="mt-4 text-sm leading-relaxed text-foreground">
          Cette personne doit se connecter avec le mot de passe temporaire et le changer dans les 72 heures.
        </p>

        <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
          <Button className={SECONDARY_ACTION_CLASS} onClick={onClose} type="button" variant="unstyled">Fermer</Button>
          <Button className={PRIMARY_ACTION_CLASS} onClick={onCreateAnother} type="button" variant="unstyled">Créer un autre compte</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
