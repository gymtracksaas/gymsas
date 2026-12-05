"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, Loader2, Search, UserRound } from "lucide-react";
import { useAsyncOptions } from "@ui-sdk/react/async-options";
import {
  Combobox,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxItemIndicator,
  ComboboxLabel,
  ComboboxList,
  ComboboxStatus,
  ComboboxTrigger,
} from "@ui-sdk/react/combobox";

import {
  MEMBER_SEARCH_LIMIT,
  MEMBER_SEARCH_MAX_QUERY,
  parseMemberSearchOutcome,
  type MemberSearchOption,
} from "../member-search-contract";

const SEARCH_BUTTON_CLASS = "min-h-10 rounded-md border border-current px-3 font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-background py-2 pr-10 pl-9 text-base text-foreground shadow-xs transition-colors placeholder:text-muted-foreground focus:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm";

const MemberSearchContext = createContext<{ query: string; setQuery: (query: string) => void } | null>(null);

export function MembershipMemberSearch({ children, initialQuery }: { children: ReactNode; initialQuery: string }) {
  const [query, setQuery] = useState(initialQuery);
  return <MemberSearchContext.Provider value={{ query, setQuery }}>{children}</MemberSearchContext.Provider>;
}

export function MemberCombobox({
  organizationId,
  siteId,
  disabled = false,
  required = true,
}: {
  organizationId: string;
  siteId: string;
  disabled?: boolean;
  required?: boolean;
}) {
  const memberSearch = useContext(MemberSearchContext);
  const [defaultQuery] = useState(() => memberSearch?.query ?? "");
  const input = useRef<HTMLInputElement>(null);
  const startedInitialSearch = useRef(false);
  const [open, setOpen] = useState(false);
  const load = useCallback(
    async (query: string, { signal, page }: { signal: AbortSignal; page: number }) => {
      const response = await fetch("/dashboard/memberships/member-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, siteId, query, offset: page * MEMBER_SEARCH_LIMIT }),
        signal,
      });
      if (!response.ok) throw new Error("Member search is unavailable.");
      const payload: unknown = await response.json();
      const outcome = parseMemberSearchOutcome(payload);
      if (!outcome) throw new Error("Member search is unavailable.");
      if (!outcome.ok) throw new Error(outcome.message);
      return { items: outcome.items.map((item) => ({ ...item, query })), hasMore: outcome.hasMore };
    },
    [organizationId, siteId],
  );

  const options = useAsyncOptions<MemberSearchOption & { query: string }>(load, {
    debounce: 250,
    minLength: 0,
    query: defaultQuery,
    immediate: false,
  });

  const items = options.status === "error"
    ? []
    : options.items.filter((item) => item.query === options.query);

  function startInitialSearch() {
    if (disabled || startedInitialSearch.current || options.status !== "idle" || options.items.length > 0) return;
    startedInitialSearch.current = true;
    options.reload();
  }

  function resumeSearch(loadPage: () => void) {
    input.current?.focus();
    setOpen(true);
    loadPage();
  }

  return (
    <Combobox<string>
      autoHighlight="always"
      defaultQuery={defaultQuery}
      disabled={disabled}
      filter={false}
      items={items}
      name="memberId"
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (nextOpen) startInitialSearch();
      }}
      onQueryChange={(query, details) => {
        if (details.reason === "focus-out" || details.reason === "outside-press") {
          if (query === "") details.cancel();
          return;
        }
        if (details.reason !== "item-press") {
          options.setQuery(query);
          memberSearch?.setQuery(query);
        }
      }}
      open={open}
      required={required}
      status={options.status}
    >
      <div className="flex flex-col gap-1.5">
        <ComboboxLabel className="text-sm font-medium text-foreground">
          Active member
        </ComboboxLabel>
        {options.status === "error" ? (
          <div className="flex items-center gap-3 text-sm text-danger-foreground" role="alert">
            <span>Member search is unavailable.</span>
            <button className={SEARCH_BUTTON_CLASS} disabled={disabled} type="button" onClick={() => resumeSearch(options.reload)}>
              Retry
            </button>
          </div>
        ) : options.hasMore && items.length > 0 ? (
          <button
            className={`self-start text-sm ${SEARCH_BUTTON_CLASS}`}
            disabled={disabled || options.status === "loading"}
            type="button"
            onClick={() => resumeSearch(options.loadMore)}
          >
            Load more members
          </button>
        ) : null}
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <ComboboxInput
            className={INPUT_CLASS}
            maxLength={MEMBER_SEARCH_MAX_QUERY}
            onFocus={startInitialSearch}
            ref={input}
            placeholder="Search by name or phone"
          />
          <ComboboxTrigger
            aria-label="Show members"
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed"
          >
            {options.status === "loading" ? (
              <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <ChevronDown aria-hidden="true" className="size-4" />
            )}
          </ComboboxTrigger>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Search matches the start of a first name, last name, or phone number. Search one term at a time. Only active
          members at the selected site are available.
        </p>
      </div>

      <ComboboxContent
        className="z-50 max-h-(--available-height) w-(--anchor-width) min-w-[18rem] overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
        data-gymtrack-member-picker=""
      >
        <ComboboxStatus className="px-3 py-2 text-xs font-medium text-muted-foreground">
          {(state) =>
            state.status === "error"
              ? null
              : state.loading
                ? "Searching members…"
                : state.count === 1
                  ? "1 member"
                  : `${state.count} members`
          }
        </ComboboxStatus>
        <ComboboxEmpty className="px-3 py-6 text-center text-sm text-muted-foreground">
          {(state) =>
            options.status === "idle" && state.empty
              ? state.query
                ? `No active members match “${state.query}”.`
                : "No active members are available at this site."
              : null
          }
        </ComboboxEmpty>
        <ComboboxList className="max-h-72 overflow-y-auto overscroll-contain">
          {items.map((item) => (
            <ComboboxItem
              className="flex cursor-default items-start gap-3 rounded-lg px-2.5 py-2 text-sm outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted data-[selected]:bg-accent"
              key={item.value}
              label={item.label}
              value={item.value}
            >
              <span
                aria-hidden="true"
                className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full border border-border bg-muted text-muted-foreground"
              >
                <UserRound className="size-3.5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-foreground">{item.label}</span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {item.detail}
                </span>
              </span>
              <ComboboxItemIndicator className="mt-1 shrink-0 text-primary">
                <Check aria-hidden="true" className="size-4" />
              </ComboboxItemIndicator>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
