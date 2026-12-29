"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { DASHBOARD_LINK_CLASS } from "../_components/overview/overview-styles";
import { updateSetupChecklistAction } from "../_components/overview/setup-checklist/actions";

const FAILED_MESSAGE = "Rien n’a été enregistré. Réessayez dans un instant.";

export function ReopenSetupChecklistButton({ organizationId }: { organizationId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reopen() {
    if (pending) return;
    setPending(true);
    setError(null);
    setStatus(null);
    try {
      const result = await updateSetupChecklistAction(organizationId, { action: "reopen" });
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setStatus("La liste de démarrage est réaffichée sur le tableau de bord.");
      markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
      router.refresh();
    } catch {
      setError(FAILED_MESSAGE);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button className="min-h-11" disabled={pending} onClick={reopen} size="operational" type="button" variant="outline">
          {pending ? "Enregistrement…" : "Réafficher la liste de démarrage"}
        </Button>
        {status ? (
          <Link
            className={DASHBOARD_LINK_CLASS}
            href={`/dashboard?organization=${encodeURIComponent(organizationId)}`}
            prefetch={false}
          >
            Ouvrir le tableau de bord<span aria-hidden="true">&nbsp;→</span>
          </Link>
        ) : null}
      </div>
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
      {status ? <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status">{status}</p> : null}
    </div>
  );
}
