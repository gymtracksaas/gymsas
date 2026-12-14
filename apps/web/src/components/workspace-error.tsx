"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { telemetryConfig } from "@/lib/telemetry/config";

export default function WorkspaceError({ error, retry, boundary }: { error: Error; retry: () => void; boundary: "dashboard" | "admin" }) {
  useEffect(() => {
    if (telemetryConfig().sentry) {
      void import("@/lib/telemetry/sentry-browser").then(({ captureBoundaryError }) => captureBoundaryError(error, boundary)).catch(() => {});
    }
  }, [error, boundary]);

  return (
    <section aria-labelledby="workspace-error-title" className="space-y-4 p-6">
      <h1 id="workspace-error-title" className="text-2xl font-semibold">This page couldn’t load</h1>
      <Button onClick={retry}>Try again</Button>
    </section>
  );
}
