"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";

function unverified(): undefined {
  return undefined;
}

export function ProfileSession({ revision, children }: { revision: string | null; children: ReactNode }) {
  const current = useSyncExternalStore(observeSessionRevision, currentSessionRevision, unverified);
  useEffect(() => {
    if (current !== undefined && current !== revision) window.location.reload();
  }, [current, revision]);

  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  return current === revision ? children : null;
}
