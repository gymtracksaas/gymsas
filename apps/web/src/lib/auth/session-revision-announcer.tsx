"use client";

import { useEffect } from "react";

import { installFormHistorySettleGuard } from "@/lib/form-history-settle";
import { announceSessionChangeAfterNavigation } from "./session-revision.ts";

installFormHistorySettleGuard();

export function SessionRevisionAnnouncer() {
  useEffect(() => {
    announceSessionChangeAfterNavigation();
  }, []);
  return null;
}
