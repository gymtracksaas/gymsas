"use client";

import { useSaveFeedback } from "../_components/form-outcome";
import { Info } from "lucide-react";
import { createContext, useActionState, useCallback, useContext, useEffect, useEffectEvent, useId, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Dialog, DialogClose, DialogActions, DialogContent, DialogHeader, DialogTrigger, focusFirstField } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TimeZoneCombobox } from "@/components/time-zone-combobox";
import { DiscardChangesDialog, UnsavedChangesProvider, useSurroundingUnsavedChanges, useUnsavedChanges } from "@/components/unsaved-changes";
import { saveSiteAction } from "./actions";
import { SITE_LIMIT_MESSAGE, type Site, type SiteFormState } from "./contracts";

function SiteDialogContent({ title, description, children, onCloseAutoFocus }: { title: string; description: string; children?: ReactNode; onCloseAutoFocus?: (event: Event) => void }) {
  return (
    <DialogContent
      onOpenAutoFocus={focusFirstField}
      onCloseAutoFocus={onCloseAutoFocus}
      onPointerDownOutside={(event) => event.preventDefault()}
    >
      <DialogHeader description={description} title={title} />
      {children}
    </DialogContent>
  );
}

export function SiteLimitDialog() {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button aria-label="Informations sur la limite de sites" size="icon-operational" type="button" variant="outline">
          <Info aria-hidden="true" />
        </Button>
      </DialogTrigger>
      <SiteDialogContent title="Limite de sites atteinte" description={SITE_LIMIT_MESSAGE} />
    </Dialog>
  );
}

type SiteSelection = { site?: Site; defaultTimezone: string; trigger: HTMLButtonElement };
const OpenSiteForm = createContext<((selection: SiteSelection) => void) | null>(null);

export function SiteFormController({ organizationId, children, canAdd }: { canAdd: boolean; organizationId: string; children: ReactNode }) {
  const [selection, setSelection] = useState<SiteSelection | null>(null);
  const [created, setCreated] = useState("");
  const notify = useSaveFeedback();
  const confirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (created) confirmation.current?.closest('[role="dialog"]')?.querySelector("h2")?.focus();
  }, [created]);
  const close = useCallback(() => { setSelection(null); setCreated(""); }, []);
  const guard = useUnsavedChanges();
  return (
    <OpenSiteForm.Provider value={setSelection}>
      {children}
      {selection && (
        <UnsavedChangesProvider guard={guard}>
          <Dialog open onOpenChange={open => { if (!open) guard.run(close); }}>
            <SiteDialogContent
              title={created ? "Site ajouté" : selection.site ? "Modifier le site" : "Ajouter un site"}
              description={created || "Indiquez le nom du site et son fuseau horaire."}
              onCloseAutoFocus={event => {
                event.preventDefault();
                const { trigger } = selection;
                (trigger.isConnected && !trigger.disabled ? trigger : document.getElementById("sites-region"))?.focus();
              }}
            >
              {created ? <div ref={confirmation}><DialogActions>
                <DialogClose asChild><Button variant="outline" type="button">Fermer</Button></DialogClose>
                {canAdd && <Button type="button" onClick={() => setCreated("")}>Ajouter un autre site</Button>}
              </DialogActions></div> : <SiteForm organizationId={organizationId} site={selection.site} defaultTimezone={selection.defaultTimezone} onClose={close} onSaved={name => {
                guard.saved();
                if (selection.site) {
                  notify("Site mis à jour");
                  close();
                } else setCreated(name);
              }} />}
              <DiscardChangesDialog guard={guard} />
            </SiteDialogContent>
          </Dialog>
        </UnsavedChangesProvider>
      )}
    </OpenSiteForm.Provider>
  );
}

export function SiteFormTrigger({ site, defaultTimezone }: Omit<SiteSelection, "trigger">) {
  const open = useContext(OpenSiteForm);
  const title = site ? "Modifier le site" : "Ajouter un site";
  return (
    <Button
      aria-haspopup="dialog"
      aria-label={site ? `Modifier le site ${site.name}` : title}
      className="h-11 px-4"
      type="button"
      variant={site ? "outline" : "default"}
      onClick={event => open?.({ site, defaultTimezone, trigger: event.currentTarget })}
    >
      {title}
    </Button>
  );
}

const INITIAL: SiteFormState = { status: "idle" };

function SiteForm({ organizationId, site, defaultTimezone, onClose, onSaved }: {
  onSaved: (name: string) => void;
  organizationId: string;
  site?: Site;
  defaultTimezone: string;
  onClose: () => void;
}) {
  const nameId = useId();
  const nameErrorId = `${nameId}-error`;
  const nameRef = useRef<HTMLInputElement | null>(null);
  const timezoneRef = useRef<HTMLInputElement | null>(null);
  const router = useRouter();
  const track = useSurroundingUnsavedChanges()?.track;
  const [name, setName] = useState(site?.name ?? "");
  const [timezone, setTimezone] = useState(site?.timezone ?? defaultTimezone);
  const [errorKey, setErrorKey] = useState(0);
  const [state, submit, pending] = useActionState(saveSiteAction.bind(null, organizationId, site?.id ?? null), INITIAL);
  const needsRefresh = state.status === "error" && state.refresh;
  const nameError = state.status === "error" && state.field === "name" ? state.message : null;
  const timezoneError = state.status === "error" && state.field === "timezone" ? state.message : null;
  const formError = state.status === "error" && !state.field ? state.message : null;

  const saved = useEffectEvent(() => onSaved(name.trim()));
  useEffect(() => { nameRef.current?.focus(); }, []);
  useEffect(() => {
    if (state.status === "saved") {
      saved();
      return;
    }
    if (state.status === "error") {
      if (state.field === "name") nameRef.current?.focus();
      else if (state.field === "timezone") timezoneRef.current?.focus();
    }
  }, [state]);

  return (
    <form action={submit} onSubmit={() => setErrorKey((count) => count + 1)} className="mt-2 space-y-5" noValidate ref={track}>
      <fieldset className="space-y-4" disabled={pending || needsRefresh}>
        <div className="space-y-2">
          <Label htmlFor={nameId}>Nom du site</Label>
          <Input
            aria-describedby={nameError ? nameErrorId : undefined}
            aria-invalid={nameError ? true : undefined}
            className="h-11 aria-invalid:border-danger-foreground"
            id={nameId}
            maxLength={150}
            name="name"
            onChange={(event) => setName(event.target.value)}
            ref={nameRef}
            required
            value={name}
          />
          {nameError ? (
            <p key={errorKey} className="text-xs font-medium text-danger-foreground" id={nameErrorId} role="alert">
              {nameError}
            </p>
          ) : null}
        </div>
        <TimeZoneCombobox
          value={timezone}
          onValueChange={setTimezone}
          disabled={pending || needsRefresh}
          error={timezoneError}
          errorKey={errorKey}
          inputRef={timezoneRef}
        />
      </fieldset>
      {formError ? <p key={errorKey} className="text-sm text-destructive" role="alert">{formError}</p> : null}
      <DialogActions>
        <DialogClose asChild>
          <Button className="h-11 px-4" type="button" variant="outline">Annuler</Button>
        </DialogClose>
        {needsRefresh ? (
          <Button className="h-11 px-4" type="button" onClick={() => { router.refresh(); onClose(); }}>Actualiser les sites</Button>
        ) : (
          <Button className="h-11 px-4" disabled={pending} type="submit">{pending ? "Enregistrement…" : site ? "Enregistrer le site" : "Créer le site"}</Button>
        )}
      </DialogActions>
    </form>
  );
}
