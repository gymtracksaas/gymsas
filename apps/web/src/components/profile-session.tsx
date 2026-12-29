"use client";

import { useEffect, useSyncExternalStore, type ReactNode } from "react";
import { useRouter } from "next/navigation";

import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";

function unverified(): undefined {
  return undefined;
}

export function ProfileSession({ revision, children }: { revision: string | null; children: ReactNode }) {
  const router = useRouter();
  const current = useSyncExternalStore(observeSessionRevision, currentSessionRevision, unverified);
  useEffect(() => {
    if (current !== undefined && current !== revision) router.refresh();
  }, [current, revision, router]);

  useEffect(() => {
    function restore(event: PageTransitionEvent) {
      if (event.persisted) window.location.reload();
    }
    window.addEventListener("pageshow", restore);
    return () => window.removeEventListener("pageshow", restore);
  }, []);

  return current === revision ? children : null;
}
