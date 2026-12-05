"use client";

import { Info, X } from "lucide-react";
import { createContext, useActionState, useCallback, useContext, useEffect, useId, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Dialog } from "radix-ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveSiteAction } from "./actions";
import { SITE_LIMIT_MESSAGE, type Site, type SiteFormState } from "./contracts";

function SiteDialogContent({ title, description, children, onCloseAutoFocus }: { title: string; description: string; children?: ReactNode; onCloseAutoFocus?: (event: Event) => void }) {
  return (
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-40 bg-black/70" />
      <Dialog.Content
        className="fixed inset-x-0 bottom-0 z-50 max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-t-2xl border border-border bg-card p-5 text-foreground shadow-2xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)] sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6"
        onOpenAutoFocus={(event) => {
          const firstInput = (event.target as HTMLElement).querySelector("input");
          if (firstInput) {
            event.preventDefault();
            firstInput.focus();
          }
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onPointerDownOutside={(event) => event.preventDefault()}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <Dialog.Title className="text-xl font-semibold tracking-tight">{title}</Dialog.Title>
            <Dialog.Description className="mt-1 text-sm leading-relaxed text-muted-foreground">{description}</Dialog.Description>
          </div>
          <Dialog.Close asChild>
            <Button aria-label="Close dialog" className="size-11" size="icon" type="button" variant="ghost">
              <X aria-hidden="true" />
            </Button>
          </Dialog.Close>
        </div>
        {children}
      </Dialog.Content>
    </Dialog.Portal>
  );
}

export function SiteLimitDialog() {
  return (
    <Dialog.Root>
      <Dialog.Trigger asChild>
        <Button aria-label="Site limit information" className="size-11" size="icon" type="button" variant="outline">
          <Info aria-hidden="true" />
        </Button>
      </Dialog.Trigger>
      <SiteDialogContent title="Site limit reached" description={SITE_LIMIT_MESSAGE} />
    </Dialog.Root>
  );
}

type SiteSelection = { site?: Site; defaultTimezone: string; trigger: HTMLButtonElement };
const OpenSiteForm = createContext<((selection: SiteSelection) => void) | null>(null);

export function SiteFormController({ organizationId, children }: { organizationId: string; children: ReactNode }) {
  const [selection, setSelection] = useState<SiteSelection | null>(null);
  const close = useCallback(() => setSelection(null), []);
  return (
    <OpenSiteForm.Provider value={setSelection}>
      {children}
      {selection && (
        <Dialog.Root open onOpenChange={open => { if (!open) close(); }}>
          <SiteDialogContent
            title={selection.site ? "Edit site" : "Add site"}
            description="Set the site name and local time zone."
            onCloseAutoFocus={event => {
              event.preventDefault();
              const { trigger } = selection;
              (trigger.isConnected && !trigger.disabled ? trigger : document.getElementById("sites-region"))?.focus();
            }}
          >
            <SiteForm organizationId={organizationId} site={selection.site} defaultTimezone={selection.defaultTimezone} onClose={close} />
          </SiteDialogContent>
        </Dialog.Root>
      )}
    </OpenSiteForm.Provider>
  );
}

export function SiteFormTrigger({ site, defaultTimezone }: Omit<SiteSelection, "trigger">) {
  const open = useContext(OpenSiteForm);
  const title = site ? "Edit site" : "Add site";
  return (
    <Button
      aria-haspopup="dialog"
      aria-label={site ? `Edit site ${site.name}` : title}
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

function SiteForm({ organizationId, site, defaultTimezone, onClose }: {
  organizationId: string;
  site?: Site;
  defaultTimezone: string;
  onClose: () => void;
}) {
  const nameId = useId();
  const timezoneId = useId();
  const router = useRouter();
  const [name, setName] = useState(site?.name ?? "");
  const [timezone, setTimezone] = useState(site?.timezone ?? defaultTimezone);
  const [state, submit, pending] = useActionState(saveSiteAction.bind(null, organizationId, site?.id ?? null), INITIAL);
  const needsRefresh = state.status === "error" && state.refresh;

  useEffect(() => {
    if (state.status === "saved") onClose();
  }, [state.status, onClose]);

  return (
    <form action={submit} className="mt-5 space-y-5">
      <fieldset className="space-y-4" disabled={pending || needsRefresh}>
        <div className="space-y-2">
          <Label htmlFor={nameId}>Site name</Label>
          <Input className="h-11" id={nameId} maxLength={150} name="name" onChange={(event) => setName(event.target.value)} value={name} required />
        </div>
        <div className="space-y-2">
          <Label htmlFor={timezoneId}>Time zone</Label>
          <Input className="h-11" id={timezoneId} maxLength={50} name="timezone" onChange={(event) => setTimezone(event.target.value)} value={timezone} required />
        </div>
      </fieldset>
      {state.status === "error" ? <p className="text-sm text-destructive" role="alert">{state.message}</p> : null}
      <div className="flex flex-wrap justify-end gap-2">
        <Dialog.Close asChild>
          <Button className="h-11 px-4" type="button" variant="outline">Cancel</Button>
        </Dialog.Close>
        {needsRefresh ? (
          <Button className="h-11 px-4" type="button" onClick={() => { router.refresh(); onClose(); }}>Refresh Sites</Button>
        ) : (
          <Button className="h-11 px-4" disabled={pending} type="submit">{pending ? "Saving..." : site ? "Save site" : "Create site"}</Button>
        )}
      </div>
    </form>
  );
}
