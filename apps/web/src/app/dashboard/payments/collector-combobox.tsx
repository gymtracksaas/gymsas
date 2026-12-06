"use client";

import { useCallback } from "react";

import { AsyncCombobox } from "@/components/ui/async-combobox";

import { useLiveFilterForm } from "../_components/live-filter-form";

import {
  COLLECTOR_SEARCH_LIMIT,
  parseCollectorSearchOutcome,
} from "./collector-search-contract";

export function LedgerCollectorCombobox({
  organizationId,
  selectedAuthUserId,
  selectedLabel,
}: {
  organizationId: string;
  selectedAuthUserId?: string;
  selectedLabel: string;
}) {
  const liveFilterForm = useLiveFilterForm();
  const load = useCallback(
    async (query: string, { signal, page }: { signal: AbortSignal; page: number }) => {
      const response = await fetch("/dashboard/payments/collector-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, query, offset: page * COLLECTOR_SEARCH_LIMIT }),
        signal,
      });
      if (!response.ok) throw new Error("La recherche d’assistants est indisponible.");
      const payload: unknown = await response.json();
      const outcome = parseCollectorSearchOutcome(payload);
      if (!outcome) throw new Error("La recherche d’assistants est indisponible.");
      if (!outcome.ok) throw new Error(outcome.message);
      return { items: outcome.items, hasMore: outcome.hasMore };
    },
    [organizationId],
  );

  const pinnedOptions = [{ value: "", label: "Tous les assistants", detail: "Sans filtre par assistant" }];
  if (selectedAuthUserId) {
    pinnedOptions.push({ value: selectedAuthUserId, label: selectedLabel, detail: "Assistant sélectionné" });
  }

  return (
    <div className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56">
      <input type="hidden" name="recordedByAuthUserId" data-live-filter="true" defaultValue={selectedAuthUserId ?? ""} />
      <AsyncCombobox
        value={selectedAuthUserId ?? ""}
        label="Encaissé par"
        placeholder="Rechercher un assistant"
        triggerLabel="Afficher les assistants"
        unavailable="La recherche d’assistants est indisponible."
        retryLabel="Réessayer"
        moreLabel="Afficher plus d’assistants"
        loadingLabel="Chargement des assistants…"
        countLabel={(count) => count === 1 ? "1 assistant" : `${count} assistants`}
        emptyLabel={(query) => query ? `Aucun assistant ne correspond à « ${query} ».` : "Aucun assistant disponible."}
        load={load}
        pinnedOptions={pinnedOptions}
        onValueChange={(value) => liveFilterForm?.commitField("recordedByAuthUserId", value ?? "")}
      />
    </div>
  );
}
