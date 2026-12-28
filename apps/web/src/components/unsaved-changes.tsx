"use client";

import { cn } from "@/lib/utils";
import { dialogClass, overlayClass } from "./ui/dialog";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertDialog } from "radix-ui";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";

import { Button } from "@/components/ui/button";
import { enteredValues, hasChanged, isSamePageNavigation, type EnteredValues } from "@/lib/unsaved-changes";

interface TrackOptions {
  markSubmittedOnSubmit?: boolean;
}

interface TrackedEntry {
  start: EnteredValues | null;
  submitted: boolean;
  rearm: () => void;
}

const COPY = {
  title: "Abandonner vos modifications ?",
  description: "Ce que vous avez saisi sera perdu.",
  keep: "Continuer la saisie",
  discard: "Abandonner",
};

const FIELDS = "input, select, textarea";

const read = (root: HTMLElement) =>
  enteredValues(root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(FIELDS));

const differs = (root: HTMLElement, entry: TrackedEntry) => entry.start !== null && hasChanged(entry.start, read(root));

function createUnsavedChanges(
  setAsking: (asking: boolean) => void,
  beforeUnload: boolean,
) {
  const mounted = new Map<HTMLElement, TrackedEntry>();
  const known = new WeakMap<HTMLElement, TrackedEntry>();
  const bypassListeners = new Set<() => void>();
  let pendingLeave: (() => void) | null = null;
  let returnTargets: (Element | null)[] = [];
  let lastField: Element | null = null;
  let beforeUnloadArmed = false;
  let bypassed = false;

  function findChanged(): TrackedEntry | null {
    for (const [root, entry] of mounted) {
      if (entry.submitted || differs(root, entry)) return entry;
    }
    return null;
  }

  function isChanged() {
    return findChanged() !== null;
  }

  function onBeforeUnload(event: BeforeUnloadEvent) {
    if (bypassed || !isChanged()) return;
    event.preventDefault();
    event.returnValue = "";
  }

  function armBeforeUnload() {
    if (!beforeUnload || bypassed || beforeUnloadArmed || typeof window === "undefined") return;
    beforeUnloadArmed = true;
    window.addEventListener("beforeunload", onBeforeUnload);
  }

  function disarmBeforeUnload() {
    if (!beforeUnloadArmed || typeof window === "undefined") return;
    beforeUnloadArmed = false;
    window.removeEventListener("beforeunload", onBeforeUnload);
  }

  function keep() {
    pendingLeave = null;
    setAsking(false);
  }

  function track(root: HTMLElement | null, options?: TrackOptions) {
    if (!root) return;
    bypassed = false;
    const markSubmitted = options?.markSubmittedOnSubmit ?? true;
    const existing = known.get(root);
    let armListenersAttached = false;

    const arm = () => {
      if (armListenersAttached) {
        armListenersAttached = false;
        root.removeEventListener("input", arm, true);
        root.removeEventListener("change", arm, true);
      }
      armBeforeUnload();
    };

    const rearm = () => {
      if (!beforeUnload || armListenersAttached) return;
      armListenersAttached = true;
      root.addEventListener("input", arm, true);
      root.addEventListener("change", arm, true);
    };

    const entry: TrackedEntry = existing
      ? { ...existing, rearm }
      : { start: read(root), submitted: false, rearm };
    known.set(root, entry);
    mounted.set(root, entry);

    const remember = () => { entry.start ??= read(root); };
    const focused = (event: FocusEvent) => {
      remember();
      if (event.target instanceof Element && event.target.matches(FIELDS)) lastField = event.target;
    };
    const submitted = () => {
      if (!markSubmitted) return;
      entry.submitted ||= differs(root, entry);
      if (entry.submitted) armBeforeUnload();
    };

    root.addEventListener("focusin", focused);
    root.addEventListener("pointerdown", remember, true);
    root.addEventListener("keydown", remember, true);
    root.addEventListener("submit", submitted);
    rearm();
    return () => {
      root.removeEventListener("focusin", focused);
      root.removeEventListener("pointerdown", remember, true);
      root.removeEventListener("keydown", remember, true);
      root.removeEventListener("submit", submitted);
      if (armListenersAttached) {
        armListenersAttached = false;
        root.removeEventListener("input", arm, true);
        root.removeEventListener("change", arm, true);
      }
      mounted.delete(root);
      if (!mounted.size) {
        disarmBeforeUnload();
        keep();
      }
    };
  }

  return {
    track,
    isChanged,
    keep,
    run(leave: () => void, changed = isChanged()) {
      if (pendingLeave) return;
      if (!changed) {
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
      disarmBeforeUnload();
      keep();
      leave?.();
      for (const entry of mounted.values()) entry.rearm();
    },
    saved() {
      disarmBeforeUnload();
      for (const entry of mounted.values()) {
        entry.start = null;
        entry.submitted = false;
        entry.rearm();
      }
      keep();
    },
    bypass() {
      bypassed = true;
      disarmBeforeUnload();
      keep();
      for (const listener of bypassListeners) listener();
    },
    onBypass(listener: () => void) {
      bypassListeners.add(listener);
      return () => { bypassListeners.delete(listener); };
    },
    resume() {
      bypassed = false;
    },
    dispose() {
      disarmBeforeUnload();
    },
    restoreFocus() {
      const target = returnTargets.find((element) => element instanceof HTMLElement && element.isConnected && !element.matches(":disabled"));
      if (target instanceof HTMLElement) target.focus({ preventScroll: true });
      returnTargets = [];
    },
  };
}

export function useUnsavedChanges(options?: { beforeUnload?: boolean }) {
  const beforeUnload = options?.beforeUnload === true;
  const onSurroundingBypass = useSurroundingUnsavedChanges()?.onBypass;
  const [asking, setAsking] = useState(false);
  const [actions] = useState(() => createUnsavedChanges(setAsking, beforeUnload));

  useEffect(() => {
    if (!beforeUnload) return;
    const onPageShow = () => actions.resume();
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("pageshow", onPageShow);
      actions.dispose();
    };
  }, [actions, beforeUnload]);

  useEffect(() => {
    if (beforeUnload) return onSurroundingBypass?.(actions.bypass);
  }, [actions, beforeUnload, onSurroundingBypass]);

  return useMemo(() => ({ ...actions, asking }), [actions, asking]);
}

export type UnsavedChanges = ReturnType<typeof useUnsavedChanges>;
type UnsavedChangesActions = Omit<UnsavedChanges, "asking">;

const UnsavedChangesContext = createContext<UnsavedChangesActions | null>(null);

export function useSurroundingUnsavedChanges() {
  return useContext(UnsavedChangesContext);
}

export function UnsavedChangesProvider({ guard, children }: { guard: UnsavedChanges; children: ReactNode }) {
  const stable = useMemo<UnsavedChangesActions>(() => ({
    track: guard.track,
    isChanged: guard.isChanged,
    keep: guard.keep,
    run: guard.run,
    discard: guard.discard,
    saved: guard.saved,
    bypass: guard.bypass,
    onBypass: guard.onBypass,
    resume: guard.resume,
    dispose: guard.dispose,
    restoreFocus: guard.restoreFocus,
  }), [
    guard.track,
    guard.isChanged,
    guard.keep,
    guard.run,
    guard.discard,
    guard.saved,
    guard.bypass,
    guard.onBypass,
    guard.resume,
    guard.dispose,
    guard.restoreFocus,
  ]);
  return <UnsavedChangesContext.Provider value={stable}>{children}</UnsavedChangesContext.Provider>;
}

export function WorkspaceLink({
  href,
  fullPage,
  onNavigate,
  ...props
}: Omit<ComponentProps<typeof Link>, "href" | "onNavigate"> & {
  href: string;
  fullPage?: boolean;
  onNavigate?: () => void;
}) {
  const guard = useSurroundingUnsavedChanges();
  const router = useRouter();
  return (
    <Link
      prefetch={false}
      {...props}
      href={href}
      onNavigate={(event) => {
        onNavigate?.();
        if (fullPage) {
          event.preventDefault();
          const leave = () => window.location.assign(href);
          if (guard) guard.run(leave);
          else leave();
        } else if (guard && !isSamePageNavigation(href, window.location.href) && guard.isChanged()) {
          event.preventDefault();
          guard.run(() => router.push(href, { scroll: props.scroll }));
        }
      }}
    />
  );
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
    <AlertDialog.Root open={asking} onOpenChange={(open) => { if (!open) guard.keep(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className={cn(overlayClass, "z-50")} />
        <AlertDialog.Content
          className={dialogClass + " sm:max-w-md"}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            guard.restoreFocus();
          }}
        >
          <AlertDialog.Title className="text-xl font-semibold tracking-tight">{COPY.title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm leading-relaxed text-muted-foreground">{COPY.description}</AlertDialog.Description>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
            <AlertDialog.Cancel asChild>
              <Button size="operational" type="button" variant="outline">{COPY.keep}</Button>
            </AlertDialog.Cancel>
            <Button size="operational" type="button" variant="destructive" onClick={guard.discard}>{COPY.discard}</Button>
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
