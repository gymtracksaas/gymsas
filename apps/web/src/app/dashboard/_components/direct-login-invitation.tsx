"use client";

import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import {
  readPendingInvitationSnapshot,
  subscribePendingInvitation,
} from "@/lib/invitations/pending-invitation-browser";

export function DirectLoginInvitation({ stage }: { stage: "check" | "outage" }) {
  const router = useRouter();
  const invitation = useSyncExternalStore(
    subscribePendingInvitation,
    readPendingInvitationSnapshot,
    () => "unknown",
  );
  useEffect(() => {
    if (invitation === "unknown") return;
    const pending = readPendingInvitationSnapshot();
    if (pending === "present") {
      router.replace(stage === "outage" ? "/invite" : "/start");
    } else if (stage === "check") {
      router.replace("/dashboard?entry=login&invitation=checked");
    }
  }, [invitation, router, stage]);
  return null;
}

export function ClearDirectLoginUrl() {
  useEffect(() => {
    window.history.replaceState(null, "", "/dashboard");
  }, []);
  return null;
}
