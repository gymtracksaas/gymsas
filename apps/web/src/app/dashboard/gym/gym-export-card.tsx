"use client";

import { type FormEvent, useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { EXPORT_FAILED, exportFailureMessage } from "./gym-export-failure";

const OBJECT_URL_LIFETIME_MS = 60_000;

function saveFile(blob: Blob) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = objectUrl;
  link.download = "gymtrack-donnees.zip";
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), OBJECT_URL_LIFETIME_MS);
}

export function GymExportCard({ organizationId }: { organizationId: string }) {
  const id = useId();
  const activeExport = useRef<AbortController | null>(null);
  const passwordInput = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [downloaded, setDownloaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => activeExport.current?.abort(), []);

  async function download(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const input = passwordInput.current;
    if (activeExport.current || !input) return;
    const password = input.value;
    input.value = "";
    const controller = new AbortController();
    activeExport.current = controller;
    const { signal } = controller;
    setPending(true);
    setDownloaded(false);
    setError(null);
    try {
      const response = await fetch("/dashboard/gym/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, password }),
        cache: "no-store",
        signal,
      });
      if (!response.ok || response.headers.get("content-type") !== "application/zip") {
        const message = exportFailureMessage(response.status, await response.json().catch(() => null));
        if (signal.aborted) return;
        setError(message);
        input.focus();
        return;
      }
      const file = await response.blob();
      signal.throwIfAborted();
      saveFile(file);
      setDownloaded(true);
    } catch {
      if (!signal.aborted) setError(EXPORT_FAILED);
    } finally {
      activeExport.current = null;
      if (!signal.aborted) setPending(false);
    }
  }

  return (
    <Card aria-labelledby={`${id}-heading`} className="flex scroll-mt-24 flex-col gap-4 rounded-2xl p-5 sm:p-6" id="gym-export" role="region">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold" id={`${id}-heading`}>Exporter mes données</h2>
        <p className="text-sm text-muted-foreground">
          Téléchargez un fichier ZIP avec vos membres, abonnements, paiements, votre équipe et l’historique. Chaque sujet a son
          fichier CSV, à ouvrir dans Excel. Les photos ne sont pas incluses.
        </p>
      </div>
      <form className="flex flex-col gap-3" onSubmit={download}>
        <div className="flex flex-col gap-1.5">
          <FieldLabel htmlFor={`${id}-password`}>Votre mot de passe GymTrack</FieldLabel>
          <Input
            aria-describedby={error ? `${id}-error` : undefined}
            aria-invalid={error ? true : undefined}
            autoComplete="current-password"
            className={operationalFieldClass}
            id={`${id}-password`}
            maxLength={1024}
            name="password"
            readOnly={pending}
            ref={passwordInput}
            required
            type="password"
          />
        </div>
        {error ? <p className="text-sm text-destructive" id={`${id}-error`} role="alert">{error}</p> : null}
        <div>
          <Button className="min-h-11" disabled={pending} size="operational" type="submit" variant="outline">
            {pending ? "Préparation du fichier…" : "Télécharger mes données"}
          </Button>
        </div>
        <p className="text-sm text-muted-foreground empty:sr-only" role="status">
          {pending ? "Cela peut prendre une minute. Gardez cette page ouverte." : null}
          {downloaded ? "Fichier téléchargé. Il contient des données personnelles : gardez-le dans un endroit sûr." : null}
        </p>
      </form>
    </Card>
  );
}
