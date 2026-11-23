"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore, useTransition, type ComponentProps } from "react";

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

  useEffect(() => {
    function cancelPending() {
      requestedQuery.current = null;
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
    if (isPending || pathname !== formPathname.current) return;
    const appliedOwnQuery = requestedQuery.current === query;
    requestedQuery.current = null;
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

  return (
    <div>
      <form
        {...props}
        ref={form}
        method="get"
        onChange={(event) => {
          if (!(event.nativeEvent instanceof InputEvent && event.nativeEvent.isComposing)) apply();
        }}
        onCompositionEnd={apply}
        onSubmit={(event) => {
          event.preventDefault();
          apply();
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
