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

const COPY = {
  fr: {
    label: "Fuseau horaire",
    hint: "Utilisé pour les totaux de caisse, les échéances et la fin des abonnements de ce site.",
    placeholder: "Rechercher par ville, région ou pays",
    show: "Afficher les choix",
    unavailable: "Les fuseaux horaires n’ont pas pu être chargés.",
    retry: "Réessayer",
    more: "Afficher plus de fuseaux horaires",
    loading: "Recherche des fuseaux horaires…",
    count: (count: number) => `${count} ${count < 2 ? "fuseau horaire" : "fuseaux horaires"}`,
    empty: "Aucun fuseau horaire disponible.",
    noMatch: (query: string) => `Aucun fuseau horaire ne correspond à « ${query} ».`,
  },
  en: {
    label: "Time zone",
    hint: "Used for cash totals, due dates and membership expiry at this site.",
    placeholder: "Search by city, region, or country",
    show: "Show options",
    unavailable: "Time zones could not be loaded.",
    retry: "Retry",
    more: "Load more time zones",
    loading: "Searching time zones…",
    count: (count: number) => (count === 1 ? "1 time zone" : `${count} time zones`),
    empty: "No time zones available.",
    noMatch: (query: string) => `No time zone matches “${query}”.`,
  },
};

export interface TimeZoneComboboxProps {
  locale?: "fr" | "en";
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
  locale = "fr",
  value,
  defaultValue,
  onValueChange,
  name = "timezone",
  label = COPY[locale].label,
  hint = COPY[locale].hint,
  error,
  errorKey,
  disabled = false,
  readOnly = false,
  required = true,
  id,
  inputRef,
}: TimeZoneComboboxProps) {
  const copy = COPY[locale];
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
        placeholder={copy.placeholder}
        triggerLabel={copy.show}
        unavailable={copy.unavailable}
        retryLabel={copy.retry}
        moreLabel={copy.more}
        loadingLabel={copy.loading}
        countLabel={copy.count}
        emptyLabel={(query) => (query.trim() ? copy.noMatch(query.trim()) : copy.empty)}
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
