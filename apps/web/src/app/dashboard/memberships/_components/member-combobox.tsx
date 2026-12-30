"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { UserRound } from "lucide-react";

import { AsyncCombobox } from "@/components/ui/async-combobox";
import { formatCount } from "@/lib/ui/presentation";

import {
  MEMBER_SEARCH_LIMIT,
  MEMBER_SEARCH_MAX_QUERY,
  parseMemberSearchOutcome,
} from "../member-search-contract";

const MemberSearchContext = createContext<{ query: string; setQuery: (query: string) => void } | null>(null);

export function MembershipMemberSearch({ children, initialQuery }: { children: ReactNode; initialQuery: string }) {
  const [query, setQuery] = useState(initialQuery);
  return <MemberSearchContext.Provider value={{ query, setQuery }}>{children}</MemberSearchContext.Provider>;
}

export function MemberCombobox({
  organizationId,
  siteId,
  value,
  onValueChange,
  disabled = false,
  required = true,
}: {
  organizationId: string;
  siteId: string;
  value?: string;
  onValueChange?: (value: string | null) => void;
  disabled?: boolean;
  required?: boolean;
}) {
  const memberSearch = useContext(MemberSearchContext);
  const [defaultQuery] = useState(() => memberSearch?.query ?? "");
  const load = useCallback(
    async (query: string, { signal, page }: { signal: AbortSignal; page: number }) => {
      const response = await fetch("/dashboard/memberships/member-search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, siteId, query, offset: page * MEMBER_SEARCH_LIMIT }),
        signal,
      });
      if (!response.ok) throw new Error("La recherche de membres est indisponible.");
      const payload: unknown = await response.json();
      const outcome = parseMemberSearchOutcome(payload);
      if (!outcome) throw new Error("La recherche de membres est indisponible.");
      if (!outcome.ok) throw new Error(outcome.message);
      return { items: outcome.items, hasMore: outcome.hasMore };
    },
    [organizationId, siteId],
  );

  return (
    <AsyncCombobox
      name="memberId"
      value={value}
      onValueChange={onValueChange}
      picker
      label="Membre actif"
      placeholder="Rechercher par nom ou téléphone"
      triggerLabel="Afficher les membres"
      unavailable="La recherche de membres est indisponible."
      retryLabel="Réessayer"
      moreLabel="Afficher plus de membres"
      loadingLabel="Recherche des membres…"
      countLabel={(count) => formatCount(count, "membre")}
      emptyLabel={(query) => query ? `Aucun membre actif ne correspond à « ${query} ».` : "Aucun membre actif sur ce site."}
      hint="Cherchez par prénom et nom, dans l’ordre de votre choix, par numéro de téléphone ou par ses 4 derniers chiffres. Seuls les membres actifs du site sélectionné sont proposés."
      leading={<UserRound className="size-3.5" />}
      load={load}
      defaultQuery={defaultQuery}
      onQueryChange={memberSearch?.setQuery}
      disabled={disabled}
      required={required}
      maxLength={MEMBER_SEARCH_MAX_QUERY}
    />
  );
}
