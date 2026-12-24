"use client";

import { useEffect } from "react";
import { telemetryConfig } from "@/lib/telemetry/config";

export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    if (telemetryConfig().sentry) {
      void import("@/lib/telemetry/sentry-browser").then(({ captureBoundaryError }) => captureBoundaryError(error, "global")).catch(() => {});
    }
  }, [error]);
  return <html lang="fr"><body><main><h1>Un problème est survenu</h1><p>Veuillez réessayer.</p><button type="button" onClick={retry}>Réessayer</button></main></body></html>;
}
