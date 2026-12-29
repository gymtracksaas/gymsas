"use client";

import dynamic from "next/dynamic";
import Image from "next/image";
import { useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { Button } from "@/components/ui/button";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { PHOTO_ACCEPT, photoFileError } from "./photo-crop";

const PhotoCropDialog = dynamic(() => import("./photo-crop-dialog"), {
  ssr: false,
  loading: () => <p className="text-sm text-muted-foreground" role="status">Chargement…</p>,
});

const UPLOAD_TIMEOUT_MS = 30_000;

type ProfileKind = "members" | "staff" | "me";

function saveError(status: number): string {
  if (status === 400 || status === 413) return "Cette photo ne peut pas être utilisée. Choisissez une autre image JPEG, PNG ou WebP.";
  if (status === 401) return "Votre session a expiré. Reconnectez-vous, puis réessayez.";
  if (status === 403 || status === 404) return "Vous ne pouvez plus modifier cette photo.";
  if (status === 409) return "La photo ne peut pas être modifiée tant que la salle n’est pas active.";
  return "Impossible d’enregistrer la photo. Réessayez.";
}

export function ProfilePhoto({ kind, id, organizationId, label, photoVersion, editable = false, onVersionChange }: {
  kind: ProfileKind;
  id?: string;
  organizationId?: string;
  label: string;
  photoVersion?: string | null;
  editable?: boolean;
  onVersionChange?: (version: string | null) => void;
}) {
  const [file, setFile] = useState<{ source: File; key: number } | null>(null);
  const selection = useRef(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const chooser = useRef<HTMLButtonElement>(null);
  const remover = useRef<HTMLButtonElement>(null);
  const sourceRevision = useRef(0);
  useLayoutEffect(() => {
    sourceRevision.current += 1;
  }, [photoVersion, id, organizationId, kind]);
  const [version, setVersion] = useState(photoVersion);
  const [receivedVersion, setReceivedVersion] = useState(photoVersion);
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  if (receivedVersion !== photoVersion) {
    setReceivedVersion(photoVersion);
    setVersion(photoVersion);
  }
  const query = new URLSearchParams({
    ...(organizationId ? { organization: organizationId } : {}),
    ...(version ? { v: version } : {}),
  }).toString();
  const path = `/api/profile-photos/${kind}${id ? `/${encodeURIComponent(id)}` : ""}`;
  const url = query ? `${path}?${query}` : path;
  const visible = version !== null && failedUrl !== url;
  const removable = Boolean(version) || visible;

  const markChanged = () => markDashboardDataChanged({ sessionRevision: currentSessionRevision(), organizationId });

  const save = async (photo: Blob): Promise<string | null> => {
    const startedAt = sourceRevision.current;
    try {
      const response = await fetch(url, {
        method: "PUT", body: photo, headers: { "Content-Type": photo.type }, cache: "no-store", signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      });
      if (!response.ok) return saveError(response.status);
      const saved = await response.json() as { photoVersion: string };
      markChanged();
      setFile(null);
      if (sourceRevision.current !== startedAt) return null;
      setVersion(saved.photoVersion);
      onVersionChange?.(saved.photoVersion);
      setMessage("Photo enregistrée.");
      return null;
    } catch {
      return saveError(0);
    }
  };

  const remove = async () => {
    if (pending) return;
    const startedAt = sourceRevision.current;
    setPending(true);
    setMessage(null);
    setFailure(null);
    const removed = await fetch(url, { method: "DELETE", cache: "no-store", signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) })
      .then((response) => response.ok, () => false);
    if (removed) markChanged();
    if (sourceRevision.current !== startedAt) {
      setPending(false);
      return;
    }
    flushSync(() => {
      setPending(false);
      if (removed) setVersion((current) => current === version ? null : current);
      setMessage(removed ? "Photo supprimée." : null);
      setFailure(removed ? null : "Impossible de supprimer la photo. Réessayez.");
    });
    if (removed) onVersionChange?.(null);
    (removed ? chooser : remover).current?.focus();
  };

  const choose = (chosen: File | undefined) => {
    if (fileInput.current) fileInput.current.value = "";
    if (!chosen) return;
    const problem = photoFileError(chosen);
    setMessage(null);
    setFailure(problem);
    if (!problem) setFile({ source: chosen, key: ++selection.current });
  };

  return <div className="flex flex-wrap items-center gap-4">
    <div className="relative flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-muted text-3xl font-semibold text-muted-foreground">
      {visible ? <Image alt={`Photo de ${label}`} className="object-cover" fill key={url} onError={() => setFailedUrl(url)} sizes="96px" src={url} unoptimized /> : <span aria-label="Aucune photo de profil" role="img">{label.slice(0, 1).toUpperCase()}</span>}
    </div>
    {editable ? <div className="flex min-w-0 flex-col gap-2">
      <p className="text-sm font-medium">Photo de profil</p>
      <input accept={PHOTO_ACCEPT} aria-label="Fichier de la photo de profil" hidden onChange={(event) => choose(event.target.files?.[0])} ref={fileInput} type="file" />
      <div className="flex flex-wrap gap-2">
        <Button className="min-h-11" disabled={pending} onClick={() => fileInput.current?.click()} ref={chooser} type="button" variant="outline">{removable ? "Changer la photo" : "Choisir une photo"}</Button>
        {removable ? <Button className="min-h-11" disabled={pending} onClick={remove} ref={remover} type="button" variant="outline">Supprimer la photo</Button> : null}
      </div>
      <p className="text-xs text-muted-foreground">JPEG, PNG ou WebP, jusqu’à 25 Mo. Vous pourrez la recadrer.</p>
      {failure ? <p className="text-sm text-destructive" role="alert">{failure}</p> : null}
      <p className="text-sm" role="status">{message}</p>
    </div> : null}
    {file && !pending ? <PhotoCropDialog key={file.key} file={file.source} onClose={() => setFile(null)} onCloseAutoFocus={() => chooser.current?.focus()} onSave={save} /> : null}
  </div>;
}
