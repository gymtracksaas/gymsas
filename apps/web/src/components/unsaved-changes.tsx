"use client";

import { AlertDialog } from "radix-ui";
import { createContext, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { enteredValues, hasChanged, type EnteredValues } from "@/lib/unsaved-changes";

interface TrackedEntry {
  start: EnteredValues | null;
  submitted: boolean;
}

const FIELDS = "input, select, textarea";

const read = (root: HTMLElement) =>
  enteredValues(root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(FIELDS));

const differs = (root: HTMLElement, entry: TrackedEntry) => entry.start !== null && hasChanged(entry.start, read(root));

function createUnsavedChanges(setAsking: (asking: boolean) => void) {
  const mounted = new Map<HTMLElement, TrackedEntry>();
  const known = new WeakMap<HTMLElement, TrackedEntry>();
  let pendingLeave: (() => void) | null = null;
  let returnTargets: (Element | null)[] = [];
  let lastField: Element | null = null;

  function isChanged() {
    return [...mounted].some(([root, entry]) => entry.submitted || differs(root, entry));
  }

  function keep() {
    pendingLeave = null;
    setAsking(false);
  }

  function track(root: HTMLElement | null) {
    if (!root) return;
    const entry = known.get(root) ?? { start: read(root), submitted: false };
    known.set(root, entry);
    mounted.set(root, entry);

    const remember = () => { entry.start ??= read(root); };
    const focused = (event: FocusEvent) => {
      remember();
      if (event.target instanceof Element && event.target.matches(FIELDS)) lastField = event.target;
    };
    const submitted = () => { entry.submitted ||= differs(root, entry); };

    root.addEventListener("focusin", focused);
    root.addEventListener("pointerdown", remember, true);
    root.addEventListener("keydown", remember, true);
    root.addEventListener("submit", submitted);
    return () => {
      root.removeEventListener("focusin", focused);
      root.removeEventListener("pointerdown", remember, true);
      root.removeEventListener("keydown", remember, true);
      root.removeEventListener("submit", submitted);
      mounted.delete(root);
      if (!mounted.size) keep();
    };
  }

  return {
    track,
    isChanged,
    keep,
    run(leave: () => void) {
      if (pendingLeave) return;
      if (!isChanged()) {
        leave();
        return;
      }
      pendingLeave = leave;
      returnTargets = [lastField, document.activeElement];
      setAsking(true);
    },
    discard() {
      const leave = pendingLeave;
      for (const entry of mounted.values()) entry.submitted = false;
      keep();
      leave?.();
    },
    saved() {
      for (const entry of mounted.values()) {
        entry.start = null;
        entry.submitted = false;
      }
      keep();
    },
    restoreFocus() {
      const target = returnTargets.find((element) => element instanceof HTMLElement && element.isConnected && !element.matches(":disabled"));
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
      returnTargets = [];
    },
  };
}

export function useUnsavedChanges() {
  const [asking, setAsking] = useState(false);
  const [actions] = useState(() => createUnsavedChanges(setAsking));
  return useMemo(() => ({ ...actions, asking }), [actions, asking]);
}

export type UnsavedChanges = ReturnType<typeof useUnsavedChanges>;

const UnsavedChangesContext = createContext<UnsavedChanges | null>(null);

export function useSurroundingUnsavedChanges() {
  return useContext(UnsavedChangesContext);
}

export function UnsavedChangesProvider({ guard, children }: { guard: UnsavedChanges; children: ReactNode }) {
  return <UnsavedChangesContext.Provider value={guard}>{children}</UnsavedChangesContext.Provider>;
}

export function DiscardChangesDialog({ guard }: { guard: UnsavedChanges }) {
  const { asking, keep } = guard;
  useLayoutEffect(() => {
    if (!asking) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      keep();
    };
    document.addEventListener("keydown", onKeyDown, { capture: true });
    return () => document.removeEventListener("keydown", onKeyDown, { capture: true });
  }, [asking, keep]);

  return (
    <AlertDialog.Root open={guard.asking} onOpenChange={(open) => { if (!open) guard.keep(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/70 motion-safe:animate-in motion-safe:fade-in-0" />
        <AlertDialog.Content
          className="fixed inset-x-0 bottom-0 z-50 max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-t-2xl border border-border bg-card p-5 text-foreground shadow-2xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-[calc(100%-2rem)] sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            guard.restoreFocus();
          }}
        >
          <AlertDialog.Title className="text-xl font-semibold tracking-tight">Discard your changes?</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm leading-relaxed text-muted-foreground">What you entered in this form will be lost.</AlertDialog.Description>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
            <AlertDialog.Cancel asChild>
              <Button size="operational" type="button" variant="outline">Keep editing</Button>
            </AlertDialog.Cancel>
            <Button size="operational" type="button" variant="destructive" onClick={guard.discard}>Discard changes</Button>
          </div>
        </AlertDialog.Content>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}

function OwnUnsavedChanges({ children }: { children: ReactNode }) {
  const guard = useUnsavedChanges();
  return (
    <UnsavedChangesProvider guard={guard}>
      {children}
      <DiscardChangesDialog guard={guard} />
    </UnsavedChangesProvider>
  );
}

export function UnsavedChangesScope({ children }: { children: ReactNode }) {
  return useSurroundingUnsavedChanges() ? children : <OwnUnsavedChanges>{children}</OwnUnsavedChanges>;
}

export function UnsavedEntry({ children }: { children: ReactNode }) {
  const track = useSurroundingUnsavedChanges()?.track;
  return <div className="contents" ref={track}>{children}</div>;
}
