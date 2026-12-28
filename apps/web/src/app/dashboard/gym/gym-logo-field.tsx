"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { GymLogo } from "../_components/gym-logo";
import { PHOTO_ACCEPT, photoFileError } from "../_components/photo-crop";

const PhotoCropDialog = dynamic(() => import("../_components/photo-crop-dialog"), {
  ssr: false,
  loading: () => <p className="text-sm text-muted-foreground" role="status">Chargement…</p>,
});

const UPLOAD_TIMEOUT_MS = 30_000;

function logoSaveError(status: number): string {
  if (status === 413) return "Ce fichier est trop lourd (maximum 1 Mo). Choisissez une image plus légère.";
  if (status === 400) return "Ce fichier n’est pas une image valide. Choisissez un fichier JPEG, PNG ou WebP.";
  if (status === 401) return "Votre session a expiré. Reconnectez-vous, puis réessayez.";
  if (status === 403 || status === 404) return "Seul le propriétaire de la salle peut modifier le logo.";
  if (status === 409) return "Le logo ne peut pas être modifié tant que la salle n’est pas active.";
  return "Impossible d’enregistrer le logo. Réessayez dans un instant.";
}

export function GymLogoField({
  organizationId,
  organizationName,
  logoVersion,
  readOnly,
}: {
  organizationId: string;
  organizationName: string;
  logoVersion: string | null;
  readOnly: boolean;
}) {
  const router = useRouter();
  const [file, setFile] = useState<{ source: File; key: number } | null>(null);
  const selection = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const chooser = useRef<HTMLButtonElement>(null);
  const sourceRevision = useRef(0);
  useLayoutEffect(() => {
    sourceRevision.current += 1;
  }, [logoVersion, organizationId]);

  const [version, setVersion] = useState<string | null>(logoVersion);
  const [receivedVersion, setReceivedVersion] = useState<string | null>(logoVersion);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);

  if (receivedVersion !== logoVersion) {
    setReceivedVersion(logoVersion);
    setVersion(logoVersion);
  }

  const endpoint = `/api/profile-photos/organization?organization=${encodeURIComponent(organizationId)}`;

  const markChanged = () => {
    markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });
    router.refresh();
  };

  const save = async (photo: Blob): Promise<string | null> => {
    const startedAt = sourceRevision.current;
    try {
      const response = await fetch(endpoint, {
        method: "PUT",
        body: photo,
        headers: { "Content-Type": photo.type },
        cache: "no-store",
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      if (!response.ok) return logoSaveError(response.status);
      const saved = (await response.json()) as { photoVersion: string };
      setFile(null);
      if (sourceRevision.current === startedAt) {
        setVersion(saved.photoVersion);
        setFailure(null);
        setMessage("Logo enregistré.");
      }
      markChanged();
      return null;
    } catch {
      return logoSaveError(0);
    }
  };

  const remove = async () => {
    if (pending || readOnly) return;
    setPending(true);
    setMessage(null);
    setFailure(null);
    const removed = await fetch(endpoint, {
      method: "DELETE",
      cache: "no-store",
      signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
    }).then((response) => response.ok, () => false);

    flushSync(() => {
      setPending(false);
      if (removed) {
        setVersion(null);
        setMessage("Logo supprimé. Les initiales de la salle sont affichées.");
      } else {
        setFailure("Impossible de supprimer le logo. Réessayez.");
      }
    });
    if (removed) {
      chooser.current?.focus();
      markChanged();
    }
  };

  return (
    <Card className="flex flex-col gap-4 rounded-2xl p-5 sm:p-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-semibold">Logo de la salle</h2>
        <p className="text-sm text-muted-foreground">
          {version
            ? "Affiché dans l’application pour toute votre équipe."
            : "Aucun logo enregistré. Les initiales de votre salle s’affichent à la place."}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-4">
        <GymLogo
          logoVersion={version}
          organizationId={organizationId}
          organizationName={organizationName}
          size="lg"
        />

        {!readOnly ? (
          <div className="flex flex-col gap-2">
            <input
              accept={PHOTO_ACCEPT}
              aria-label="Choisir un logo"
              className="sr-only"
              onChange={(event) => {
                const chosen = event.currentTarget.files?.[0];
                event.currentTarget.value = "";
                if (!chosen) return;
                setMessage(null);
                const problem = photoFileError(chosen);
                if (problem) {
                  setFailure(problem);
                  return;
                }
                setFailure(null);
                selection.current += 1;
                setFile({ source: chosen, key: selection.current });
              }}
              ref={fileInput}
              type="file"
            />
            <div className="flex flex-wrap gap-2">
              <Button
                className="min-h-11"
                disabled={pending}
                onClick={() => fileInput.current?.click()}
                ref={chooser}
                type="button"
                variant="outline"
              >
                {version ? "Changer le logo" : "Ajouter un logo"}
              </Button>
              {version ? (
                <Button
                  className="min-h-11"
                  disabled={pending}
                  onClick={remove}
                  type="button"
                  variant="outline"
                >
                  {pending ? "Suppression…" : "Supprimer le logo"}
                </Button>
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              JPEG, PNG ou WebP (jusqu’à 1 Mo après recadrage). Vous pourrez le recadrer.
            </p>
          </div>
        ) : null}
      </div>

      {failure ? (
        <p className="text-sm text-destructive" role="alert">
          {failure}
        </p>
      ) : null}
      {message ? (
        <p className="text-sm text-emerald-700 dark:text-emerald-400" role="status">
          {message}
        </p>
      ) : null}

      {file && !pending ? (
        <PhotoCropDialog
          file={file.source}
          key={file.key}
          onClose={() => setFile(null)}
          onCloseAutoFocus={() => chooser.current?.focus()}
          onSave={save}
        />
      ) : null}
    </Card>
  );
}
