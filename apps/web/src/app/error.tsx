"use client";

import { useEffect } from "react";
import { telemetryConfig } from "@/lib/telemetry/config";
import { Button } from "@/components/ui/button";

export default function ErrorPage({ error, retry }: { error: Error & { digest?: string }; retry: () => void }) {
  useEffect(() => {
    if (telemetryConfig().sentry) {
      void import("@/lib/telemetry/sentry-browser").then(({ captureBoundaryError }) => captureBoundaryError(error, "root")).catch(() => {});
    }
  }, [error]);

  return (
    <main className="mx-auto max-w-lg space-y-4 p-6">
      <h1 className="text-2xl font-semibold">Un problème est survenu</h1>
      <p>Veuillez réessayer.</p>
      <Button onClick={retry}>Réessayer</Button>
    </main>
  );
}
