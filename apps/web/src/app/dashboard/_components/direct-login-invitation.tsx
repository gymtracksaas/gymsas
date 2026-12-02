"use client";

import { useRouter } from "next/navigation";
import { useEffect, useSyncExternalStore } from "react";

import {
  readPendingInvitationSnapshot,
  subscribePendingInvitation,
} from "@/lib/invitations/pending-invitation-browser";

export function DirectLoginInvitation() {
  const router = useRouter();
  const invitation = useSyncExternalStore(
    subscribePendingInvitation,
    readPendingInvitationSnapshot,
    () => "unknown",
  );
  useEffect(() => {
    if (invitation === "unknown") return;
    const pending = readPendingInvitationSnapshot();
    if (pending === "present") router.replace("/start");
    if (pending === "absent") router.replace("/dashboard");
  }, [invitation, router]);
  return null;
}
