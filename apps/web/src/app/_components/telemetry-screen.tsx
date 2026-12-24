"use client";

import { useEffect, useSyncExternalStore } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { analyticsPermission, captureScreen, setAnalyticsPermission, setAnalyticsScope, subscribePermission, suspendAnalytics } from "@/lib/telemetry/analytics";
import { telemetryConfig } from "@/lib/telemetry/config";
import { screenForPath } from "@/lib/telemetry/policy";

export function TelemetryScreen({ context, sessionRevision }: { context: string; sessionRevision: string | null }) {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const permission = useSyncExternalStore(subscribePermission, analyticsPermission, () => "denied");
  const screen = screenForPath(pathname);

  useEffect(() => {
    setAnalyticsScope(screen ? `${context}:${pathname}:${search}` : null, sessionRevision);
    return () => setAnalyticsScope(null);
  }, [context, pathname, search, screen, sessionRevision]);

  useEffect(() => {
    if (!screen) return;
    const visit = `${pathname}:${search}`;
    const record = () => {
      captureScreen({ event: "screen_viewed", screen }, visit);
    };
    record();
    const suspend = () => suspendAnalytics();
    const resume = () => { if (document.visibilityState === "visible") record(); else suspend(); };
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", record);
    document.addEventListener("visibilitychange", resume);
    return () => {
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", record);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [context, pathname, search, screen, permission]);

  if (!screen || !telemetryConfig().analytics) return null;
  return (
    <aside aria-label="Statistiques facultatives" className="flex flex-wrap items-center gap-3 border-b border-border bg-background px-4 py-2 text-sm text-foreground">
      <p className="flex-1">Les statistiques facultatives envoient les noms des écrans et les résultats de la configuration à PostHog EU. Aucun enregistrement d’écran, aucune valeur saisie. Vous pouvez changer ce choix ici.</p>
      <Button size="compact" variant="outline" aria-pressed={permission === "granted"} onClick={() => setAnalyticsPermission(true)}>Autoriser les statistiques</Button>
      <Button size="compact" variant="outline" aria-pressed={permission !== "granted"} onClick={() => setAnalyticsPermission(false)}>Désactiver les statistiques</Button>
    </aside>
  );
}
