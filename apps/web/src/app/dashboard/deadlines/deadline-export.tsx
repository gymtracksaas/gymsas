"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

export function DeadlineExport({ href }: { href: string }) {
  const activeExport = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<"unavailable" | "too-large" | null>(null);

  useLayoutEffect(() => () => activeExport.current?.abort(), [href]);

  async function download() {
    activeExport.current?.abort();
    const controller = new AbortController();
    activeExport.current = controller;
    const { signal } = controller;
    setPending(true);
    setError(null);
    try {
      const response = await fetch(href, { signal });
      signal.throwIfAborted();
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/csv")) {
        const tooLarge = response.status === 413 && (await response.json().catch(() => null))?.code === "DEADLINE_EXPORT_TOO_LARGE";
        if (!signal.aborted) setError(tooLarge ? "too-large" : "unavailable");
        return;
      }

      const blob = await response.blob();
      signal.throwIfAborted();
      const objectUrl = URL.createObjectURL(blob);
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = "gymtrack-echeances.csv";
      link.click();
    } catch {
      if (!signal.aborted) setError("unavailable");
    } finally {
      if (activeExport.current === controller) {
        activeExport.current = null;
        if (!signal.aborted) setPending(false);
      }
    }
  }

  return (
    <div>
      <Button type="button" className="h-10 px-4 max-sm:h-11" variant="outline" disabled={pending} onClick={download}>
        {pending ? "Export en cours…" : "Exporter en CSV"}
      </Button>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">{error === "too-large" ? "Trop de résultats à exporter. Affinez vos filtres et réessayez." : "L’export des échéances est indisponible."}</p>}
    </div>
  );
}
