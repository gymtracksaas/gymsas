"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useSyncExternalStore, useTransition, type ComponentProps } from "react";

const TEXT_FILTER_DEBOUNCE_MS = 300;

function subscribeToHydration() {
  return () => undefined;
}

const LiveFilterFormContext = createContext<{ commitField: (name: string, value: string) => void } | null>(null);

export function useLiveFilterForm() {
  return useContext(LiveFilterFormContext);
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

export function LiveFilterForm({ children, refreshCurrentPage, coalesceChangesMs, ...props }: Pick<
  ComponentProps<"form">, "children" | "className" | "aria-labelledby"
> & { refreshCurrentPage?: boolean; coalesceChangesMs?: number }) {
  const router = useRouter();
  const hydrated = useSyncExternalStore(subscribeToHydration, () => true, () => false);
  const pathname = usePathname();
  const formPathname = useRef(pathname);
  const query = useSearchParams().toString();
  const form = useRef<HTMLFormElement>(null);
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
      requestedQuery.current = null;
      draftQuery.current = null;
      compositionEndQuery.current = null;
      cancelDebounce();
      isComposing.current = false;
    }

    function cancelOnNavigation(event: MouseEvent) {
      if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[href]") : null;
      if (!link || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;

      cancelPending();
      if (link.hasAttribute("data-clear-filters") && form.current?.contains(link)) {
        restoreFilters(form.current, new URLSearchParams());
      }
    }
    window.addEventListener("popstate", cancelPending);
    document.addEventListener("click", cancelOnNavigation, true);
    return () => {
      window.removeEventListener("popstate", cancelPending);
      document.removeEventListener("click", cancelOnNavigation, true);
    };
  }, []);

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
  }, [isPending, pathname, query]);

  function apply() {
    if (!form.current) return;
    const next = serializeForm(form.current);
    const committedQuery = new URLSearchParams(window.location.search).toString();
    if (next === (requestedQuery.current ?? committedQuery)) {
      draftQuery.current = null;
      return;
    }

    draftQuery.current = null;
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

  function commitField(name: string, value: string) {
    if (!form.current) return;
    const field = form.current.querySelector(`[name="${name}"]`) as
      | HTMLInputElement
      | HTMLSelectElement
      | null;
    if (field) field.value = value;
    applyNow();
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
    <LiveFilterFormContext.Provider value={{ commitField }}>
      <div>
      <form
        {...props}
        ref={form}
        method="get"
        onCompositionStart={(event) => {
          if (!(event.target instanceof HTMLElement) || !event.target.getAttribute?.("name")) return;
          isComposing.current = true;
          compositionEndQuery.current = null;
          draftQuery.current = null;
          cancelDebounce();
        }}
        onChange={(event) => {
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
          } else if (coalesceChangesMs) {
            scheduleApply(coalesceChangesMs);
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
          compositionEndQuery.current = serializeForm(form.current);
          applyNow();
        }}
        onSubmit={(event) => {
          event.preventDefault();
          if (isComposing.current) return;
          applyNow();
        }}
      >
        <fieldset className="contents" disabled={!hydrated}>
          {children}
        </fieldset>
      </form>
      <p className="mt-1 min-h-4 text-xs text-muted-foreground" role="status">
        {isPending ? "Updating results..." : null}
      </p>
      </div>
    </LiveFilterFormContext.Provider>
  );
}
