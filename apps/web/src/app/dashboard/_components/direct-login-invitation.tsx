"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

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

export function DirectLoginOverview({ openOverview, fallback }: {
  openOverview: () => Promise<ReactNode>;
  fallback: ReactNode;
}) {
  const router = useRouter();
  const started = useRef(false);
  const [widgets, setWidgets] = useState<ReactNode>(fallback);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (readPendingInvitationSnapshot() === "present") {
      router.replace("/invite");
      return;
    }
    void openOverview().then(setWidgets, () => {
      setWidgets(<p role="status">Dashboard widgets are temporarily unavailable.</p>);
    });
    window.history.replaceState(null, "", "/dashboard");
  }, [openOverview, router]);
  return widgets;
}
