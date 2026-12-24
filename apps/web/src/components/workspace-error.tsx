"use client";

import { useEffect } from "react";

import { Button } from "@/components/ui/button";
import { telemetryConfig } from "@/lib/telemetry/config";

const COPY = {
  dashboard: { title: "Cette page n’a pas pu se charger", retry: "Réessayer" },
  admin: { title: "This page couldn’t load", retry: "Try again" },
} as const;

export default function WorkspaceError({ error, retry, boundary }: { error: Error; retry: () => void; boundary: "dashboard" | "admin" }) {
  useEffect(() => {
    if (telemetryConfig().sentry) {
      void import("@/lib/telemetry/sentry-browser").then(({ captureBoundaryError }) => captureBoundaryError(error, boundary)).catch(() => {});
    }
  }, [error, boundary]);

  return (
    <section aria-labelledby="workspace-error-title" className="space-y-4 p-6">
      <h1 id="workspace-error-title" className="text-2xl font-semibold">{COPY[boundary].title}</h1>
      <Button onClick={retry}>{COPY[boundary].retry}</Button>
    </section>
  );
}
