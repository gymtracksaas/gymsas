"use client";

import { useCallback, useRef, useState } from "react";
import { Check, ChevronDown, Loader2, Search } from "lucide-react";
import { useAsyncOptions } from "@ui-sdk/react/async-options";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxList,
  ComboboxStatus,
  ComboboxTrigger,
} from "@ui-sdk/react/combobox";

import {
  COLLECTOR_SEARCH_LIMIT,
  parseCollectorSearchOutcome,
  type CollectorSearchOption,
} from "./collector-search-contract";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-background py-2 pr-10 pl-9 text-base text-foreground shadow-xs transition-colors placeholder:text-muted-foreground focus:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm";

export function LedgerCollectorCombobox({
  organizationId,
  selectedAuthUserId,
  selectedLabel,
}: {
  organizationId: string;
  selectedAuthUserId?: string;
  selectedLabel: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const load = useCallback(
    async (query: string, { signal, page }: { signal: AbortSignal; page: number }) => {
      const response = await fetch("/dashboard/payments/collector-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, query, offset: page * COLLECTOR_SEARCH_LIMIT }),
        signal,
      });
      if (!response.ok) throw new Error("Collector lookup is unavailable.");
      const payload: unknown = await response.json();
      const outcome = parseCollectorSearchOutcome(payload);
      if (!outcome) throw new Error("Collector lookup is unavailable.");
      if (!outcome.ok) throw new Error(outcome.message);
      return { items: outcome.items.map((item) => ({ ...item, query })), hasMore: outcome.hasMore };
    },
    [organizationId],
  );

  const options = useAsyncOptions<CollectorSearchOption & { query: string }>(load, {
    debounce: 250,
    minLength: 0,
    query: "",
    immediate: false,
  });

  const items = options.status === "error"
    ? []
    : options.items.filter((item) => item.query === options.query);

  const selectedOption =
    selectedAuthUserId && !items.some((item) => item.value === selectedAuthUserId)
      ? [{ value: selectedAuthUserId, label: selectedLabel, detail: "Selected collector", query: options.query }]
      : [];
  const allCollectorsOption = { value: "", label: "Tous les assistants", detail: "All collectors", query: options.query };
  const visibleItems = [allCollectorsOption, ...selectedOption, ...items];

  function resume(loadPage: () => void) {
    input.current?.focus();
    setOpen(true);
    loadPage();
  }

  return (
    <div className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56">
      <label htmlFor="ledger-assistant">Encaissé par</label>
      <Combobox<string>
        autoHighlight="always"
        defaultValue={selectedAuthUserId}
        filter={false}
        items={visibleItems}
        name="recordedByAuthUserId"
        onOpenChange={(nextOpen) => {
          setOpen(nextOpen);
          if (nextOpen && options.status === "idle" && options.items.length === 0) {
            options.reload();
          }
        }}
        onQueryChange={(query, details) => {
          if (details.reason === "focus-out" || details.reason === "outside-press") {
            if (query === "") details.cancel();
            return;
          }
          if (details.reason !== "item-press") {
            options.setQuery(query);
          }
        }}
        onValueChange={(value) => {
          const hidden = document.querySelector<HTMLInputElement>('input[type="hidden"][name="recordedByAuthUserId"]');
          if (hidden) {
            hidden.value = value ?? "";
            hidden.dispatchEvent(new Event("change", { bubbles: true }));
          }
        }}
        open={open}
        status={options.status}
      >
        <div className="relative">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <ComboboxInput className={INPUT_CLASS} id="ledger-assistant" ref={input} placeholder="Search collectors" />
          <ComboboxTrigger aria-label="Show collectors" className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            {options.status === "loading" ? <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : <ChevronDown aria-hidden="true" className="size-4" />}
          </ComboboxTrigger>
        </div>
        {options.status === "error" ? (
          <div className="mt-2 flex items-center gap-3 text-sm text-danger-foreground" role="alert">
            <span>Collector lookup is unavailable.</span>
            <button className="min-h-10 rounded-md border border-current px-3 font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" type="button" onClick={() => resume(options.reload)}>
              Retry
            </button>
          </div>
        ) : options.hasMore && visibleItems.length > 0 ? (
          <button className="mt-2 self-start text-sm min-h-10 rounded-md border border-current px-3 font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none" disabled={options.status === "loading"} type="button" onClick={() => resume(options.loadMore)}>
            Load more collectors
          </button>
        ) : null}
        <ComboboxContent className="z-50 max-h-(--available-height) w-(--anchor-width) min-w-[18rem] overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0">
          <ComboboxStatus className="px-3 py-2 text-xs font-medium text-muted-foreground">
            {(state) =>
              options.status === "error"
                ? null
                : options.status === "loading"
                  ? "Loading collectors…"
                  : state.count === 1
                    ? "1 collector"
                    : `${state.count} collectors`
            }
          </ComboboxStatus>
          <ComboboxEmpty className="px-3 py-6 text-center text-sm text-muted-foreground">
            {(state) =>
              options.status === "idle" && state.empty
                ? state.query
                  ? `No collectors match “${state.query}”.`
                  : "No collectors are available."
                : null
            }
          </ComboboxEmpty>
          <ComboboxList className="max-h-72 overflow-y-auto overscroll-contain">
            {visibleItems.map((item) => (
              <ComboboxItem className="flex cursor-default items-start gap-3 rounded-lg px-2.5 py-2 text-sm outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted data-[selected]:bg-accent" key={item.value} label={item.label} value={item.value}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-medium text-foreground">{item.label}</span>
                  <span className="mt-0.5 block truncate text-xs text-muted-foreground">{item.detail}</span>
                </span>
                <ComboboxItemIndicator className="mt-1 shrink-0 text-primary">
                  <Check aria-hidden="true" className="size-4" />
                </ComboboxItemIndicator>
              </ComboboxItem>
            ))}
          </ComboboxList>
        </ComboboxContent>
      </Combobox>
    </div>
  );
}
