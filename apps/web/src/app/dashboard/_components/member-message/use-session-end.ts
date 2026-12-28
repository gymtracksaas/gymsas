"use client";

import { useEffect } from "react";
import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";

export function useSessionEnd(revision: string | null, onEnd: () => void) {
  useEffect(() => observeSessionRevision(() => {
    if (currentSessionRevision() !== revision) onEnd();
  }), [onEnd, revision]);
}
