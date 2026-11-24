"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";

export function DeadlineExport({ href }: { href: string }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(false);

  async function download() {
    setPending(true);
    setError(false);
    try {
      const response = await fetch(href);
      if (!response.ok || !response.headers.get("content-type")?.startsWith("text/csv")) {
        setError(true);
        return;
      }

      const objectUrl = URL.createObjectURL(await response.blob());
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = "gymtrack-echeances.csv";
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }

  return (
    <div>
      <Button type="button" className="h-10 px-4 max-sm:h-11" variant="outline" disabled={pending} onClick={download}>
        {pending ? "Export en cours…" : "Exporter en CSV"}
      </Button>
      {error && <p role="alert" className="mt-2 text-sm text-destructive">L’export des échéances est indisponible.</p>}
    </div>
  );
}
