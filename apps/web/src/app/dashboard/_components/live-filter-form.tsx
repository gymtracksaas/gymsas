"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore, useTransition, type ComponentProps } from "react";

const TEXT_FILTER_DEBOUNCE_MS = 150;

function subscribeToHydration() {
  return () => undefined;
}

function restoreFilters(form: HTMLFormElement, params: URLSearchParams) {
  for (const field of form.elements) {
    if (field instanceof HTMLSelectElement || (field instanceof HTMLInputElement && field.type !== "hidden")) {
      field.value = params.get(field.name) ?? field.dataset.defaultFilterValue ?? "";
    }
  }
}

function isTextInput(target: EventTarget | null): target is HTMLInputElement {
  if (!(target instanceof HTMLInputElement)) return false;
  return target.type === "" || target.type === "text" || target.type === "search";
}

export function LiveFilterForm({ children, refreshCurrentPage, ...props }: Pick<
  ComponentProps<"form">, "children" | "className" | "aria-labelledby"
> & { refreshCurrentPage?: boolean }) {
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
  const compositionJustEnded = useRef(false);

  function cancelDebounce() {
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
      debounceTimer.current = null;
    }
  }

  useEffect(() => {
    function cancelPending() {
      requestedQuery.current = null;
      cancelDebounce();
      isComposing.current = false;
      compositionJustEnded.current = false;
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
    } else if (requestedQuery.current !== null) {
      return;
    }
    if (!appliedOwnQuery && form.current) restoreFilters(form.current, new URLSearchParams(query));
  }, [isPending, pathname, query]);

  function apply() {
    if (!form.current) return;
    const params = new URLSearchParams();
    for (const [name, value] of new FormData(form.current)) {
      if (typeof value === "string" && value) params.set(name, value);
    }
    const next = params.toString();
    if (next === (requestedQuery.current ?? query)) return;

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

  function scheduleApply() {
    cancelDebounce();
    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      apply();
    }, TEXT_FILTER_DEBOUNCE_MS);
  }

  return (
    <div>
      <form
        {...props}
        ref={form}
        method="get"
        onCompositionStart={() => {
          isComposing.current = true;
          compositionJustEnded.current = false;
          cancelDebounce();
        }}
        onChange={(event) => {
          if (isComposing.current) return;
          if (event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing) return;
          if (compositionJustEnded.current) {
            compositionJustEnded.current = false;
            return;
          }
          if (isTextInput(event.target)) {
            scheduleApply();
          } else {
            applyNow();
          }
        }}
        onKeyDown={(event) => {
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
        onCompositionEnd={() => {
          isComposing.current = false;
          compositionJustEnded.current = true;
          applyNow();
        }}
        onSubmit={(event) => {
          event.preventDefault();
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
  );
}
