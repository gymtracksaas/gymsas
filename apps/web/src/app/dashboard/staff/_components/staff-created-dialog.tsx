"use client";

import { CheckCircle2 } from "lucide-react";

import { PRIMARY_ACTION_CLASS, SECONDARY_ACTION_CLASS } from "@/components/actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";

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
        <DialogHeader
          description={<>{created.displayName} peut maintenant se connecter à cette salle.</>}
          icon={<CheckCircle2 aria-hidden="true" />}
          title="Compte créé"
        />

        <dl className="mt-2 grid gap-3 rounded-xl border border-success-border bg-success/40 p-4 sm:grid-cols-2">
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Nom</dt>
            <dd className="mt-1 break-words text-sm text-foreground">{created.displayName}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">E-mail</dt>
            <dd className="mt-1 break-all text-sm text-foreground">{created.email}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Rôle</dt>
            <dd className="mt-1 break-words text-sm text-foreground">{created.roleName}</dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-muted-foreground">Sites</dt>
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
