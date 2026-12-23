"use client";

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

export type UnsavedChangesLocale = "en" | "fr";

interface TrackOptions {
  locale?: UnsavedChangesLocale;
  markSubmittedOnSubmit?: boolean;
}

interface TrackedEntry {
  start: EnteredValues | null;
  submitted: boolean;
  locale: UnsavedChangesLocale;
  rearm: () => void;
}

const COPY: Record<UnsavedChangesLocale, { title: string; description: string; keep: string; discard: string }> = {
  en: {
    title: "Discard your changes?",
    description: "What you entered in this form will be lost.",
    keep: "Keep editing",
    discard: "Discard changes",
  },
  fr: {
    title: "Abandonner vos modifications ?",
    description: "Ce que vous avez saisi sera perdu.",
    keep: "Continuer la saisie",
    discard: "Abandonner",
  },
};

const FIELDS = "input, select, textarea";

const read = (root: HTMLElement) =>
  enteredValues(root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(FIELDS));

const differs = (root: HTMLElement, entry: TrackedEntry) => entry.start !== null && hasChanged(entry.start, read(root));

function createUnsavedChanges(
  setAsking: (asking: UnsavedChangesLocale | false) => void,
  beforeUnload: boolean,
) {
  const mounted = new Map<HTMLElement, TrackedEntry>();
  const known = new WeakMap<HTMLElement, TrackedEntry>();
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
    const locale = options?.locale ?? "en";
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
      ? { ...existing, locale, rearm }
      : { start: read(root), submitted: false, locale, rearm };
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
    run(leave: () => void) {
      if (pendingLeave) return;
      const changed = findChanged();
      if (!changed) {
        leave();
        return;
      }
      pendingLeave = leave;
      returnTargets = [lastField, document.activeElement];
      setAsking(changed.locale);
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
  const [asking, setAsking] = useState<UnsavedChangesLocale | false>(false);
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
    guard.resume,
    guard.dispose,
    guard.restoreFocus,
  ]);
  return <UnsavedChangesContext.Provider value={stable}>{children}</UnsavedChangesContext.Provider>;
}

export function WorkspaceLink({
  href,
  onNavigate,
  ...props
}: Omit<ComponentProps<typeof Link>, "href" | "onNavigate"> & {
  href: string;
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
        if (guard && !isSamePageNavigation(href, window.location.href) && guard.isChanged()) {
          event.preventDefault();
          guard.run(() => router.push(href));
        }
      }}
    />
  );
}

export function DiscardChangesDialog({ guard }: { guard: UnsavedChanges }) {
  const { asking, keep } = guard;
  const copy = COPY[asking || "en"];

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
    <AlertDialog.Root open={Boolean(asking)} onOpenChange={(open) => { if (!open) guard.keep(); }}>
      <AlertDialog.Portal>
        <AlertDialog.Overlay className="fixed inset-0 z-50 bg-black/70 motion-safe:animate-in motion-safe:fade-in-0" />
        <AlertDialog.Content
          className="fixed inset-x-0 bottom-0 z-50 max-h-[calc(100dvh-1rem)] overflow-y-auto rounded-t-2xl border border-border bg-card p-5 text-foreground shadow-2xl sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-[calc(100%-2rem)] sm:max-w-md sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:p-6"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            guard.restoreFocus();
          }}
        >
          <AlertDialog.Title className="text-xl font-semibold tracking-tight">{copy.title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-2 text-sm leading-relaxed text-muted-foreground">{copy.description}</AlertDialog.Description>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row-reverse">
            <AlertDialog.Cancel asChild>
              <Button size="operational" type="button" variant="outline">{copy.keep}</Button>
            </AlertDialog.Cancel>
            <Button size="operational" type="button" variant="destructive" onClick={guard.discard}>{copy.discard}</Button>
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
