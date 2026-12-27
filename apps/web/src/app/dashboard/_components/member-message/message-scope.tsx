"use client";

import { createContext, useContext, type ReactNode } from "react";

export interface MessageScope {
  organizationId: string;
  organizationName: string;
  editableSiteIds: string[];
}

const Scope = createContext<MessageScope | null>(null);

export function useMessageScope() {
  return useContext(Scope);
}

export function MessageScopeProvider({ scope, children }: { scope: MessageScope; children: ReactNode }) {
  return <Scope.Provider value={scope}>{children}</Scope.Provider>;
}
