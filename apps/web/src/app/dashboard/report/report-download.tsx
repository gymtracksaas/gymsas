"use client";

import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { saveFile } from "@/lib/save-file";
import { reportFileFailure, reportFileName, type ReportFormat } from "./contracts";

const formats: readonly ReportFormat[] = ["pdf", "csv"];

export function ReportDownload({ organizationId, month, siteId }: { organizationId: string; month: string; siteId: string | null }) {
  const id = useId();
  const active = useRef<AbortController | null>(null);
  const [pending, setPending] = useState<ReportFormat | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => active.current?.abort(), []);

  async function download(format: ReportFormat) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setPending(format);
    setStatus(`Préparation du fichier ${format.toUpperCase()}…`);
    setError(null);
    try {
      const response = await fetch("/dashboard/report/file", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, month, siteId, format }),
        cache: "no-store",
        signal,
      });
      const expected = format === "pdf" ? "application/pdf" : "text/csv";
      if (!response.ok || !response.headers.get("content-type")?.startsWith(expected)) {
        if (signal.aborted) return;
        setStatus("");
        setError(reportFileFailure(response.status));
        return;
      }
      const file = await response.blob();
      signal.throwIfAborted();
      saveFile(file, reportFileName(month, format));
      setStatus(`Fichier ${format.toUpperCase()} téléchargé.`);
    } catch {
      if (signal.aborted) return;
      setStatus("");
      setError(reportFileFailure(0));
    } finally {
      active.current = null;
      if (!signal.aborted) setPending(null);
    }
  }

  return (
    <div aria-labelledby={`${id}-label`} className="flex flex-wrap items-center gap-2" role="group">
      <span className="text-sm font-medium" id={`${id}-label`}>Télécharger</span>
      {formats.map((format) => (
        <Button
          aria-disabled={pending ? true : undefined}
          aria-label={`Télécharger en ${format.toUpperCase()}`}
          className="aria-disabled:opacity-50"
          key={format}
          onClick={() => download(format)}
          size="operational"
          variant="outline"
        >
          {format.toUpperCase()}
        </Button>
      ))}
      <p className="text-sm text-muted-foreground empty:sr-only" role="status">{status}</p>
      {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
    </div>
  );
}
