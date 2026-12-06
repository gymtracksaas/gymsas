"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { UserRound } from "lucide-react";

import { AsyncCombobox } from "@/components/ui/async-combobox";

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
      return { items: outcome.items, hasMore: outcome.hasMore };
    },
    [organizationId, siteId],
  );

  return (
    <AsyncCombobox
      name="memberId"
      picker
      label="Active member"
      placeholder="Search by name or phone"
      triggerLabel="Show members"
      unavailable="Member search is unavailable."
      retryLabel="Retry"
      moreLabel="Load more members"
      loadingLabel="Searching members…"
      countLabel={(count) => count === 1 ? "1 member" : `${count} members`}
      emptyLabel={(query) => query ? `No active members match “${query}”.` : "No active members are available at this site."}
      hint="Search matches the start of a first name, last name, or phone number. Search one term at a time. Only active members at the selected site are available."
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
