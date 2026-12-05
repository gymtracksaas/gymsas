"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { telemetryConfig } from "@/lib/telemetry/config";

export default function WorkspaceError({ error, retry }: { error: Error; retry: () => void }) {
  useEffect(() => {
    if (telemetryConfig().sentry) {
      void import("@/lib/telemetry/sentry-browser").then(({ captureException }) => captureException(error)).catch(() => {});
    }
  }, [error]);

  return (
    <section aria-labelledby="workspace-error-title" className="space-y-4 p-6">
      <h1 id="workspace-error-title" className="text-2xl font-semibold">This page couldn’t load</h1>
      <Button onClick={retry}>Try again</Button>
    </section>
  );
}
