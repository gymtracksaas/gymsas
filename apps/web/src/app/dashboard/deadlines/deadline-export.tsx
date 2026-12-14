"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

const OBJECT_URL_LIFETIME_MS = 60_000;

type ExportStatus = "downloaded" | "empty" | "unavailable" | "too-large" | null;

const statusMessages: Record<Exclude<ExportStatus, null>, string> = {
  downloaded: "Export téléchargé.",
  empty: "Aucune échéance à exporter pour ces filtres.",
  unavailable: "L’export des échéances est indisponible.",
  "too-large": "Trop de résultats à exporter. Affinez vos filtres et réessayez.",
};

function hasDataRows(csv: string) {
  return csv.split(/\r?\n/).slice(1).some((line) => line.trim().length > 0);
}

export function DeadlineExport({ href }: { href: string }) {
  const activeExport = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [status, setStatus] = useState<ExportStatus>(null);

  useLayoutEffect(() => () => activeExport.current?.abort(), [href]);

  async function download() {
    activeExport.current?.abort();
    const controller = new AbortController();
    activeExport.current = controller;
    const { signal } = controller;
    setPending(true);
    setStatus(null);
    try {
      const response = await fetch(href, { signal, cache: "no-store" });
      signal.throwIfAborted();
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/csv")) {
        const tooLarge = response.status === 413 && (await response.json().catch(() => null))?.code === "DEADLINE_EXPORT_TOO_LARGE";
        if (!signal.aborted) setStatus(tooLarge ? "too-large" : "unavailable");
        return;
      }

      const blob = await response.blob();
      signal.throwIfAborted();
      const csv = await blob.text();
      signal.throwIfAborted();
      if (!hasDataRows(csv)) {
        setStatus("empty");
        return;
      }
      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = "gymtrack-echeances.csv";
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), OBJECT_URL_LIFETIME_MS);
      setStatus("downloaded");
    } catch {
      if (!signal.aborted) setStatus("unavailable");
    } finally {
      if (activeExport.current === controller) {
        activeExport.current = null;
        if (!signal.aborted) setPending(false);
      }
    }
  }

  const failed = status === "unavailable" || status === "too-large";
  return (
    <div>
      <Button type="button" className="h-10 px-4 max-sm:h-11" variant="outline" disabled={pending} onClick={download}>
        {pending ? "Export en cours…" : "Exporter en CSV"}
      </Button>
      <p role="status" className={status && !failed ? "mt-2 text-sm text-muted-foreground" : "sr-only"}>
        {status && !failed ? statusMessages[status] : null}
      </p>
      {(status === "unavailable" || status === "too-large") && <p role="alert" className="mt-2 text-sm text-destructive">{statusMessages[status]}</p>}
    </div>
  );
}
