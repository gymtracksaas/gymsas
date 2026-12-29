"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, useTransition, type ComponentProps } from "react";

import { hasAppliedFilter } from "../_lib/applied-filters";

const TEXT_FILTER_DEBOUNCE_MS = 300;
let clearedPathname: string | null = null;

function subscribeToHydration() {
  return () => undefined;
}

function restoreFilters(form: HTMLFormElement, params: URLSearchParams) {
  for (const field of form.elements) {
    if (!(field instanceof HTMLElement) || !field.getAttribute?.("name")) continue;
    if (field instanceof HTMLSelectElement || (field instanceof HTMLInputElement && field.type !== "hidden")) {
      field.value = params.get(field.name) ?? field.dataset.defaultFilterValue ?? "";
    }
    if (field instanceof HTMLInputElement && field.type === "hidden" && field.dataset.liveFilter === "true") {
      field.value = params.get(field.name) ?? "";
    }
  }
}

function focusFirstFilter(form: HTMLFormElement) {
  for (const field of form.elements) {
    if (field instanceof HTMLSelectElement || (field instanceof HTMLInputElement && field.type !== "hidden")) {
      field.focus();
      return;
    }
  }
}

function isTextInput(target: EventTarget | null): target is HTMLInputElement {
  if (!(target instanceof HTMLInputElement)) return false;
  return target.type === "" || target.type === "text" || target.type === "search";
}

function isScheduledInput(target: EventTarget | null): target is HTMLInputElement {
  return isTextInput(target) || (target instanceof HTMLInputElement && target.type === "date");
}

function serializeForm(form: HTMLFormElement | null): string {
  if (!form) return "";
  const params = new URLSearchParams();
  for (const [name, value] of new FormData(form)) {
    if (typeof value === "string" && value) params.set(name, value);
  }
  return params.toString();
}

export function LiveFilterForm({ children, refreshCurrentPage, manual, pendingLabel = manual ? "Actualisation des paiements…" : "Actualisation des résultats…", ...props }: Pick<
  ComponentProps<"form">, "children" | "className" | "aria-labelledby"
> & { refreshCurrentPage?: boolean; manual?: boolean; pendingLabel?: string }) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const pathname = usePathname();
  const formPathname = useRef(pathname);
  const query = useSearchParams().toString();
  const form = useRef<HTMLFormElement>(null);
  const [resetVersion, setResetVersion] = useState(0);
  const [unappliedEdit, setUnappliedEdit] = useState<{ query: string; changed: boolean } | null>(null);
  const hasUnappliedChanges = unappliedEdit?.query === query && unappliedEdit.changed;
  const [isPending, startTransition] = useTransition();
  const requestedQuery = useRef<string | null>(null);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isComposing = useRef(false);
  const compositionEndQuery = useRef<string | null>(null);
  const draftQuery = useRef<string | null>(null);

  function cancelDebounce() {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
  }

  useEffect(() => {
    function cancelPending() {
      clearedPathname = null;
      requestedQuery.current = null;
      draftQuery.current = null;
      compositionEndQuery.current = null;
      cancelDebounce();
      isComposing.current = false;
      setUnappliedEdit(null);
    }

    function cancelOnNavigation(event: MouseEvent) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;

      cancelPending();
      if (link.hasAttribute("data-clear-filters") && form.current?.contains(link)) {
        clearedPathname = window.location.pathname;
        if (manual) setTimeout(() => setResetVersion(version => version + 1));
        restoreFilters(form.current, new URLSearchParams());
      }
    }
    window.addEventListener("popstate", cancelPending);
    document.addEventListener("click", cancelOnNavigation, true);
    return () => {
      window.removeEventListener("popstate", cancelPending);
      document.removeEventListener("click", cancelOnNavigation, true);
    };
  }, [manual]);

  useEffect(() => {
    return () => {
      cancelDebounce();
    };
  }, []);

  useEffect(() => {
    if (isPending || pathname !== formPathname.current) return;
    const appliedOwnQuery = requestedQuery.current === query;
    if (appliedOwnQuery) {
      requestedQuery.current = null;
      compositionEndQuery.current = null;
      if (!debounceTimer.current) draftQuery.current = null;
      return;
    }
    const hasQueuedDraft = draftQuery.current !== null && draftQuery.current !== query;
    if (hasQueuedDraft || isComposing.current) {
      if (requestedQuery.current !== null && requestedQuery.current !== query) {
        requestedQuery.current = null;
      }
      return;
    }
    if (requestedQuery.current !== null && requestedQuery.current !== query) {
      requestedQuery.current = null;
    }
    if (form.current) restoreFilters(form.current, new URLSearchParams(query));
  }, [isPending, manual, pathname, query]);

  useEffect(() => {
    if (clearedPathname !== pathname || hasAppliedFilter(Object.fromEntries(new URLSearchParams(query)))) return;
    clearedPathname = null;
    if (form.current && !document.activeElement?.matches("a, button, input, select, textarea")) focusFirstFilter(form.current);
  }, [pathname, query]);

  function updateUnappliedChanges() {
    if (!manual || !form.current) return;
    const applied = new URLSearchParams(window.location.search);
    setUnappliedEdit({ query, changed: Array.from(new FormData(form.current)).some(([name, value]) =>
      typeof value === "string" && value !== (applied.get(name) ?? "")) });
  }

  function apply() {
    if (!form.current) return;
    const next = serializeForm(form.current);
    const committedQuery = new URLSearchParams(window.location.search).toString();
    if (next === (requestedQuery.current ?? committedQuery)) {
      draftQuery.current = null;
      if (manual) setUnappliedEdit(null);
      return;
    }

    draftQuery.current = null;
    if (manual) setUnappliedEdit(null);
    requestedQuery.current = next;
    const href = window.location.pathname + "?" + next;
    startTransition(() => {
      if (refreshCurrentPage) {
        window.history.replaceState(null, "", href);
        router.refresh();
      } else {
        router.replace(href, { scroll: false });
      }
    });
  }

  function applyNow() {
    cancelDebounce();
    apply();
  }

  function scheduleApply(delayMs = TEXT_FILTER_DEBOUNCE_MS) {
    cancelDebounce();
    draftQuery.current = serializeForm(form.current);
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      apply();
    }, delayMs);
  }

  return (
    <div>
      <form
        {...props}
        ref={form}
        method="get"
        onInput={updateUnappliedChanges}
        onCompositionStart={(event) => {
          if (!(event.target instanceof HTMLElement) || !event.target.getAttribute?.("name")) return;
          isComposing.current = true;
          compositionEndQuery.current = null;
          draftQuery.current = null;
          cancelDebounce();
        }}
        onChange={(event) => {
          if (manual) {
            updateUnappliedChanges();
            return;
          }
          if (isComposing.current) return;
          if (event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing) return;
          if (!(event.target instanceof HTMLElement) || !("name" in event.target) || !event.target.getAttribute?.("name")) return;
          if (compositionEndQuery.current !== null) {
            const currentQuery = serializeForm(form.current);
            if (compositionEndQuery.current === currentQuery) {
              compositionEndQuery.current = null;
              return;
            }
            compositionEndQuery.current = null;
          }
          if (isScheduledInput(event.target)) {
            scheduleApply();
          } else {
            applyNow();
          }
        }}
        onKeyDown={(event) => {
          if (!(event.target instanceof HTMLElement) || !event.target.getAttribute?.("name")) return;
          if (
            event.key === "Enter" &&
            isTextInput(event.target) &&
            !isComposing.current &&
            !(event.nativeEvent instanceof KeyboardEvent && event.nativeEvent.isComposing) &&
            event.keyCode !== 229
          ) {
            event.preventDefault();
            applyNow();
          }
        }}
        onCompositionEnd={(event) => {
          if (!(event.target instanceof HTMLElement) || !event.target.getAttribute?.("name")) return;
          isComposing.current = false;
          if (manual) return;
          compositionEndQuery.current = serializeForm(form.current);
          applyNow();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (isComposing.current) return;
          applyNow();
        }}
      >
        <fieldset key={resetVersion} className="contents" disabled={!hydrated}>
          {children}
        </fieldset>
        {manual && hasUnappliedChanges ? <p className="basis-full text-sm text-muted-foreground" role="status">Les filtres ont changé. La liste affiche encore les filtres précédents.</p> : null}
      </form>
      <p className="mt-1 -mb-4 min-h-4 text-xs text-muted-foreground" role="status">
        {isPending ? pendingLabel : null}
      </p>
    </div>
  );
}
