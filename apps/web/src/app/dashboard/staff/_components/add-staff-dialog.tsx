"use client";

import { X } from "lucide-react";
import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { DiscardChangesDialog, UnsavedChangesProvider, useUnsavedChanges } from "@/components/unsaved-changes";
import type { CreateStaffAction } from "../actions";
import { CreateStaffForm } from "./create-staff-form";
import { StaffCreatedDialog, type CreatedStaffSummary } from "./staff-created-dialog";

const AddStaffContext = createContext<((trigger: HTMLElement) => void) | null>(null);

export function AddStaffButton() {
  const openDialog = useContext(AddStaffContext);
  if (!openDialog) return null;
  return (
    <Button
      aria-haspopup="dialog"
      className="w-full sm:w-auto"
      data-add-staff=""
      onClick={(event) => openDialog(event.currentTarget)}
      size="operational"
      type="button"
    >
      Ajouter une personne
    </Button>
  );
}

export function AddStaffProvider({ action, organizationId, sessionRevision, sites, children }: {
  action: CreateStaffAction;
  organizationId: string;
  sessionRevision: string | null;
  sites: { id: string; name: string }[];
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<CreatedStaffSummary | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const confirming = useRef(false);
  const guard = useUnsavedChanges();

  const openDialog = useCallback((target: HTMLElement) => {
    trigger.current = target;
    setOpen(true);
  }, []);
  const close = () => {
    if (!busy) guard.run(() => setOpen(false));
  };
  const focusTrigger = () => {
    const target = trigger.current?.isConnected
      ? trigger.current
      : document.querySelector<HTMLElement>("[data-add-staff]");
    target?.focus();
  };

  return (
    <>
      <AddStaffContext.Provider value={openDialog}>{children}</AddStaffContext.Provider>
      <Dialog onOpenChange={(next) => { if (!next) close(); }} open={open}>
        <DialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (!confirming.current) focusTrigger();
          }}
          onFocusOutside={(event) => event.preventDefault()}
          onOpenAutoFocus={(event) => {
            const firstField = contentRef.current?.querySelector<HTMLElement>("input:not([type='hidden'])");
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
              <DialogTitle className="text-xl font-semibold tracking-tight">Ajouter une personne</DialogTitle>
              <DialogDescription className="mt-1 text-sm leading-relaxed text-muted-foreground">
                Choisissez Caissier ou un rôle personnalisé existant. La personne doit changer son mot de passe temporaire dans les 72 heures. Un propriétaire ne peut pas renvoyer lui-même les identifiants.
              </DialogDescription>
            </div>
            <Button aria-label="Fermer la fenêtre" disabled={busy} onClick={close} size="icon-operational" type="button" variant="ghost">
              <X aria-hidden="true" />
            </Button>
          </div>
          <div className="mt-5">
            <UnsavedChangesProvider guard={guard}>
              <CreateStaffForm
                action={action}
                onBusyChange={setBusy}
                onCancel={close}
                onCreated={(summary) => {
                  confirming.current = true;
                  setCreated(summary);
                  setOpen(false);
                }}
                organizationId={organizationId}
                sessionRevision={sessionRevision}
                sites={sites}
              />
            </UnsavedChangesProvider>
          </div>
          <DiscardChangesDialog guard={guard} />
        </DialogContent>
      </Dialog>
      {created ? (
        <StaffCreatedDialog
          created={created}
          onClose={() => {
            confirming.current = false;
            setCreated(null);
            requestAnimationFrame(focusTrigger);
          }}
          onCreateAnother={() => {
            confirming.current = false;
            setCreated(null);
            setOpen(true);
          }}
          open
        />
      ) : null}
    </>
  );
}
