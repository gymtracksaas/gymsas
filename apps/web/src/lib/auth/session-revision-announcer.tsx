"use client";

import { useEffect } from "react";

import { announceSessionChangeAfterNavigation } from "./session-revision.ts";

export function SessionRevisionAnnouncer() {
  useEffect(() => {
    announceSessionChangeAfterNavigation();
  }, []);
  return null;
}
