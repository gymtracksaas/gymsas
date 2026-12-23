"use client";

import { useCallback, useRef, useState } from "react";

import { AsyncCombobox } from "@/components/ui/async-combobox";

import {
  COLLECTOR_SEARCH_LIMIT,
  parseCollectorSearchOutcome,
  type CollectorSearchOption,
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
  const [draft, setDraft] = useState(selectedAuthUserId ?? "");
  const input = useRef<HTMLInputElement>(null);
  const results = useRef(new Map<string, { expires: number; items: CollectorSearchOption[]; hasMore: boolean }>());
  const load = useCallback(
    async (query: string, { signal, page }: { signal: AbortSignal; page: number }) => {
      const key = JSON.stringify([organizationId, query, page]);
      const cached = results.current.get(key);
      if (cached && cached.expires > Date.now()) return cached;
      const response = await fetch("/dashboard/payments/collector-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, query, offset: page * COLLECTOR_SEARCH_LIMIT }),
        signal,
      });
      if (!response.ok) throw new Error("La recherche d’encaisseurs est indisponible.");
      const payload: unknown = await response.json();
      const outcome = parseCollectorSearchOutcome(payload);
      if (!outcome) throw new Error("La recherche d’encaisseurs est indisponible.");
      if (!outcome.ok) throw new Error(outcome.message);
      const result = { items: outcome.items, hasMore: outcome.hasMore, expires: Date.now() + 300_000 };
      signal.throwIfAborted();
      if (results.current.size >= 20) results.current.clear();
      results.current.set(key, result);
      return result;
    },
    [organizationId],
  );

  const pinnedOptions = [{ value: "", label: "Tous les encaisseurs", detail: "Sans filtre par encaisseur" }];
  if (selectedAuthUserId) {
    pinnedOptions.push({ value: selectedAuthUserId, label: selectedLabel, detail: "Encaisseur sélectionné" });
  }

  return (
    <div className="flex min-w-44 flex-1 flex-col gap-1.5 text-sm font-medium sm:max-w-56">
      <input ref={input} type="hidden" name="recordedByAuthUserId" value={draft} readOnly />
      <AsyncCombobox
        value={draft}
        label="Encaissé par"
        placeholder="Rechercher un encaisseur"
        triggerLabel="Afficher les encaisseurs"
        unavailable="La recherche d’encaisseurs est indisponible."
        retryLabel="Réessayer"
        moreLabel="Afficher plus d’encaisseurs"
        loadingLabel="Chargement des encaisseurs…"
        countLabel={(count) => count === 1 ? "1 encaisseur" : `${count} encaisseurs`}
        emptyLabel={(query) => query ? `Aucun encaisseur ne correspond à « ${query} ».` : "Aucun encaisseur disponible."}
        load={load}
        pinnedOptions={pinnedOptions}
        onValueChange={(value) => {
          const next = value ?? "";
          setDraft(next);
          if (input.current) {
            input.current.value = next;
            input.current.form?.dispatchEvent(new Event("input", { bubbles: true }));
          }
        }}
      />
    </div>
  );
}
