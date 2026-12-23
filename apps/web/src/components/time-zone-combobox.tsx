"use client";

import { useCallback, useMemo, useState, type Ref } from "react";
import { Globe } from "lucide-react";

import { AsyncCombobox } from "@/components/ui/async-combobox";
import {
  DEFAULT_TIME_ZONE,
  formatTimeZoneLabel,
  pageOfTimeZones,
  searchTimeZones,
  supportedTimeZones,
  toTimeZoneOption,
} from "@/lib/time-zones";

const DEFAULT_TIME_ZONE_HINT =
  "Used for cash totals, due dates and membership expiry at this site.";

export interface TimeZoneComboboxProps {
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  name?: string;
  label?: string;
  hint?: string;
  error?: string | null;
  errorKey?: number;
  disabled?: boolean;
  readOnly?: boolean;
  required?: boolean;
  id?: string;
  inputRef?: Ref<HTMLInputElement>;
}

export function TimeZoneCombobox({
  value,
  defaultValue,
  onValueChange,
  name = "timezone",
  label = "Time zone",
  hint = DEFAULT_TIME_ZONE_HINT,
  error,
  errorKey,
  disabled = false,
  readOnly = false,
  required = true,
  id,
  inputRef,
}: TimeZoneComboboxProps) {
  const isControlled = value !== undefined;
  const [uncontrolled, setUncontrolled] = useState(
    () => (defaultValue?.trim() ? defaultValue : DEFAULT_TIME_ZONE),
  );
  const selected = isControlled ? value : uncontrolled;

  const pinnedOptions = useMemo(
    () => (selected ? [toTimeZoneOption(selected)] : []),
    [selected],
  );

  const load = useCallback(
    async (query: string, { page }: { signal: AbortSignal; page: number }) => {
      const matches = searchTimeZones(supportedTimeZones(), query, selected);
      return pageOfTimeZones(matches, page);
    },
    [selected],
  );

  const handleValueChange = useCallback(
    (next: string | null) => {
      if (!next) return;
      if (!isControlled) setUncontrolled(next);
      onValueChange?.(next);
    },
    [isControlled, onValueChange],
  );

  return (
    <div>
      {name ? <input aria-hidden="true" className="hidden" name={name} readOnly tabIndex={-1} type="text" value={selected} /> : null}
      <AsyncCombobox
        id={id}
        inputRef={inputRef}
        label={label}
        placeholder="Search by city, region, or country"
        triggerLabel="Show options"
        unavailable="Time zones could not be loaded."
        retryLabel="Retry"
        moreLabel="Load more time zones"
        loadingLabel="Searching time zones…"
        countLabel={(count) => (count === 1 ? "1 time zone" : `${count} time zones`)}
        emptyLabel={(query) =>
          query.trim()
            ? `No time zone matches “${query.trim()}”.`
            : "No time zones available."
        }
        hint={hint}
        error={error}
        errorKey={errorKey}
        leading={<Globe className="size-3.5" />}
        load={load}
        debounce={0}
        itemToLabel={formatTimeZoneLabel}
        pinnedOptions={pinnedOptions}
        showPinnedWhenSearching={false}
        value={selected}
        onValueChange={handleValueChange}
        disabled={disabled}
        readOnly={readOnly}
        required={required}
        maxLength={50}
      />
    </div>
  );
}
