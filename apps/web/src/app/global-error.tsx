"use client";

import { useEffect } from "react";
import { telemetryConfig } from "@/lib/telemetry/config";

export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    if (telemetryConfig().sentry) {
      void import("@/lib/telemetry/sentry-browser").then(({ captureBoundaryError }) => captureBoundaryError(error, "global")).catch(() => {});
    }
  }, [error]);
  return <html lang="en"><body><main><h1>Something went wrong</h1><p>Please try again.</p><button type="button" onClick={retry}>Try again</button></main></body></html>;
}
