"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import { telemetryConfig } from "@/lib/telemetry/config";

export default function GlobalError({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    if (telemetryConfig().sentry) Sentry.captureException(error);
  }, [error]);
  return <html lang="en"><body><main><h1>Something went wrong</h1><p>Please try again.</p><button type="button" onClick={retry}>Try again</button></main></body></html>;
}
