"use client";

import { Button } from "@/components/ui/button";
import { useId, useRef, useState, type ReactNode, type Ref } from "react";
import { Check, ChevronDown, Loader2, Search } from "lucide-react";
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

const SEARCH_BUTTON_CLASS = "min-h-11 rounded-md border border-current px-3 font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";

const INPUT_CLASS =
  "h-11 w-full rounded-lg border border-border bg-background py-2 pr-11 pl-9 text-base text-foreground shadow-xs transition-colors placeholder:text-muted-foreground focus:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none aria-invalid:border-danger-foreground disabled:cursor-not-allowed disabled:opacity-60 sm:text-sm";

interface Option {
  value: string;
  label: string;
  detail: string;
}

interface AsyncComboboxProps {
  label: string;
  placeholder: string;
  triggerLabel: string;
  unavailable: string;
  retryLabel: string;
  moreLabel: string;
  loadingLabel: string;
  countLabel: (count: number) => string;
  emptyLabel: (query: string) => string;
  load: (query: string, page: { signal: AbortSignal; page: number }) => Promise<{ items: Option[]; hasMore: boolean }>;
  pinnedOptions?: Option[];
  showPinnedWhenSearching?: boolean;
  itemToLabel?: (value: string) => string;
  debounce?: number;
  id?: string;
  inputRef?: Ref<HTMLInputElement>;
  value?: string;
  name?: string;
  defaultQuery?: string;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  maxLength?: number;
  hint?: string;
  error?: string | null;
  errorKey?: number;
  leading?: ReactNode;
  onQueryChange?: (query: string) => void;
  onValueChange?: (value: string | null) => void;
  picker?: boolean;
}

function assignRef<T>(ref: Ref<T> | undefined, value: T | null) {
  if (!ref) return;
  if (typeof ref === "function") {
    ref(value);
  } else {
    ref.current = value;
  }
}

export function AsyncCombobox({
  label, placeholder, triggerLabel, unavailable, retryLabel, moreLabel, loadingLabel,
  countLabel, emptyLabel, load, pinnedOptions, showPinnedWhenSearching = true, itemToLabel,
  debounce = 250, id, inputRef, value, name, defaultQuery,
  disabled, readOnly, required, maxLength, hint, error, errorKey, leading,
  onQueryChange, onValueChange, picker,
}: AsyncComboboxProps) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  const input = useRef<HTMLInputElement>(null);
  const startedInitialSearch = useRef(false);
  const [open, setOpen] = useState(false);
  const options = useAsyncOptions<Option & { query: string }>(async (query, page) => {
    const result = await load(query, page);
    return { ...result, items: result.items.map((item) => ({ ...item, query })) };
  }, {
    debounce,
    minLength: 0,
    query: defaultQuery ?? "",
    immediate: false,
  });
  const items = options.status === "error" ? [] : options.items.filter((item) => item.query === options.query);
  const activePinned =
    pinnedOptions && (showPinnedWhenSearching || options.query.trim().length === 0)
      ? pinnedOptions
      : undefined;
  const visibleItems = [
    ...(activePinned ?? []).filter((option) => !items.some((item) => item.value === option.value)),
    ...items,
  ];

  function startInitialSearch() {
    if (disabled || readOnly || startedInitialSearch.current || options.status !== "idle" || options.items.length > 0) return;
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
      readOnly={readOnly}
      filter={false}
      itemToLabel={itemToLabel}
      items={visibleItems}
      name={name}
      value={value}
      onValueChange={onValueChange}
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
          onQueryChange?.(query);
        }
      }}
      open={open}
      required={required}
      status={options.status}
    >
      <div className="flex flex-col gap-1.5">
        <ComboboxLabel className="text-sm font-medium text-foreground">
          {label}
        </ComboboxLabel>
        {options.status === "error" ? (
          <div className="flex items-center gap-3 text-sm text-danger-foreground" role="alert">
            <span>{unavailable}</span>
            <Button variant="unstyled" className={SEARCH_BUTTON_CLASS} disabled={disabled} type="button" onClick={() => resumeSearch(options.reload)}>
              {retryLabel}
            </Button>
          </div>
        ) : options.hasMore && items.length > 0 ? (
          <Button variant="unstyled"
            className={`self-start text-sm ${SEARCH_BUTTON_CLASS}`}
            disabled={disabled || options.status === "loading"}
            type="button"
            onClick={() => resumeSearch(options.loadMore)}
          >
            {moreLabel}
          </Button>
        ) : null}
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <ComboboxInput
            aria-describedby={describedBy}
            aria-invalid={error ? true : undefined}
            className={INPUT_CLASS}
            id={inputId}
            maxLength={maxLength}
            onFocus={name ? startInitialSearch : undefined}
            onKeyDown={(event) => {
              if (event.key === "Escape" && (open || event.defaultPrevented)) {
                setOpen(false);
              }
            }}
            ref={(node) => {
              input.current = node;
              assignRef(inputRef, node);
            }}
            placeholder={placeholder}
          />
          <ComboboxTrigger
            aria-label={triggerLabel}
            className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed"
          >
            {options.status === "loading" ? (
              <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <ChevronDown aria-hidden="true" className="size-4" />
            )}
          </ComboboxTrigger>
        </div>
        {hint ? (
          <p className="text-xs leading-relaxed text-muted-foreground" id={hintId}>
            {hint}
          </p>
        ) : null}
        {error ? (
          <p
            key={errorKey}
            className="text-xs font-medium text-danger-foreground"
            id={errorId}
            role="alert"
          >
            {error}
          </p>
        ) : null}
      </div>

      <ComboboxContent
        className="z-50 max-h-(--available-height) w-(--anchor-width) min-w-[min(18rem,calc(100vw-1rem))] max-w-[calc(100vw-1rem)] overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0"
        data-gymtrack-member-picker={picker ? "" : undefined}
      >
        <ComboboxStatus className="px-3 py-2 text-xs font-medium text-muted-foreground">
          {() => {
            if (options.status === "error") return null;
            if (options.status === "loading") return loadingLabel;
            return activePinned && items.length === 0 && !options.hasMore
              ? emptyLabel(options.query)
              : countLabel(items.length);
          }}
        </ComboboxStatus>
        {activePinned ? null : (
          <ComboboxEmpty className="px-3 py-6 text-center text-sm text-muted-foreground">
            {(state) => options.status === "idle" && state.empty ? emptyLabel(state.query) : null}
          </ComboboxEmpty>
        )}
        <ComboboxList className="max-h-72 overflow-y-auto overscroll-contain">
          {visibleItems.map((item) => (
            <ComboboxItem
              className="flex min-h-11 cursor-default items-center gap-3 rounded-lg px-2.5 py-2 text-sm outline-none data-[disabled]:pointer-events-none data-[disabled]:opacity-50 data-[highlighted]:bg-muted data-[selected]:bg-accent"
              key={item.value}
              label={item.label}
              value={item.value}
            >
              {leading ? <span
                aria-hidden="true"
                className="grid size-7 shrink-0 place-items-center rounded-full border border-border bg-muted text-muted-foreground"
              >
                {leading}
              </span> : null}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-foreground">{item.label}</span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                  {item.detail}
                </span>
              </span>
              <ComboboxItemIndicator className="shrink-0 text-primary">
                <Check aria-hidden="true" className="size-4" />
              </ComboboxItemIndicator>
            </ComboboxItem>
          ))}
        </ComboboxList>
      </ComboboxContent>
    </Combobox>
  );
}
