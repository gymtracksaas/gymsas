"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { directLoginCanonicalHref } from "@/lib/auth/start-routing";
import {
  readPendingInvitationSnapshot,
  subscribePendingInvitation,
} from "@/lib/invitations/pending-invitation-browser";

export function DirectLoginInvitation({ children, fallback }: {
  children: ReactNode;
  fallback: ReactNode;
}) {
  const router = useRouter();
  const invitation = useSyncExternalStore(
    subscribePendingInvitation,
    readPendingInvitationSnapshot,
    () => "unknown",
  );
  useEffect(() => {
    if (invitation === "unknown") return;
    if (readPendingInvitationSnapshot() === "present") {
      router.replace("/invite");
    }
  }, [invitation, router]);
  return invitation === "absent" ? children : fallback;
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
      setWidgets(<p role="status">Les blocs du tableau de bord sont temporairement indisponibles.</p>);
    });
  }, [openOverview, router]);
  return widgets;
}

export function DirectLoginCanonicalUrl({ organizationId }: { organizationId: string }) {
  useEffect(() => {
    const canonical = directLoginCanonicalHref(window.location, organizationId);
    if (canonical) window.history.replaceState(null, "", canonical);
  }, [organizationId]);
  return null;
}
