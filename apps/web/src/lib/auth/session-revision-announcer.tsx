"use client";

import { useEffect } from "react";

import { announceSessionChangeAfterNavigation } from "./session-revision";

export function SessionRevisionAnnouncer() {
  useEffect(() => {
    announceSessionChangeAfterNavigation();
  }, []);
  return null;
}
