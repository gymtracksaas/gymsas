"use client";

import { useEffect, useSyncExternalStore } from "react";

import {
  readPendingInvitationSnapshot,
  subscribePendingInvitation,
} from "@/lib/invitations/pending-invitation-browser";

export function DirectLoginInvitation() {
  const invitation = useSyncExternalStore(
    subscribePendingInvitation,
    readPendingInvitationSnapshot,
    () => "unknown",
  );
  useEffect(() => {
    if (invitation === "present") window.location.replace("/start");
  }, [invitation]);
  return null;
}
