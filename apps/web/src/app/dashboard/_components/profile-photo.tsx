"use client";

import Image from "next/image";
import { useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  clearOwnProfilePhotoHint,
  readOwnProfilePhotoHint,
  setOwnProfilePhotoHint,
} from "./own-profile-photo-hint";

type ProfileKind = "members" | "staff" | "me";

export function ProfilePhoto({ kind, id, organizationId, label, editable = false }: {
  kind: ProfileKind;
  id?: string;
  organizationId?: string;
  label: string;
  editable?: boolean;
}) {
  const [file, setFile] = useState<File | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const [hasPhoto, setHasPhoto] = useState(true);
  const [version, setVersion] = useState(0);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const path = `/api/profile-photos/${kind}${id ? `/${encodeURIComponent(id)}` : ""}`;
  const url = `${path}${organizationId ? `?organization=${encodeURIComponent(organizationId)}&v=${version}` : `?v=${version}`}`;

  const save = async () => {
    if (!file || pending) return;
    if (file.size > 1_048_576) {
      setMessage("La photo doit peser au maximum 1 Mo.");
      return;
    }
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(url, { method: "PUT", body: file, headers: { "Content-Type": file.type }, cache: "no-store" });
      if (!response.ok) {
        setMessage(response.status === 413 ? "La photo doit peser au maximum 1 Mo." : response.status === 400
          ? "Choisissez une image JPEG, PNG ou WebP valide." : "Impossible d’enregistrer la photo. Réessayez.");
        return;
      }
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      setHasPhoto(true);
      setVersion((current) => current + 1);
      if (kind === "me") setOwnProfilePhotoHint(label, Date.now());
      setMessage("Photo enregistrée.");
    } catch {
      setMessage("Impossible d’enregistrer la photo. Réessayez.");
    } finally {
      setPending(false);
    }
  };

  const remove = async () => {
    if (pending) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(url, { method: "DELETE", cache: "no-store" });
      if (!response.ok) {
        setMessage("Impossible de supprimer la photo. Réessayez.");
        return;
      }
      setHasPhoto(false);
      setVersion((current) => current + 1);
      if (kind === "me") clearOwnProfilePhotoHint(label);
      setMessage("Photo supprimée.");
    } catch {
      setMessage("Impossible de supprimer la photo. Réessayez.");
    } finally {
      setPending(false);
    }
  };

  return <div className="flex flex-wrap items-center gap-4">
    <div className="relative flex size-24 shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-muted text-3xl font-semibold text-muted-foreground">
      {hasPhoto ? <Image alt={`Photo de ${label}`} className="object-cover" fill key={url} onError={() => { setHasPhoto(false); if (kind === "me") clearOwnProfilePhotoHint(label); }} onLoad={() => { if (kind === "me" && !readOwnProfilePhotoHint(label)) setOwnProfilePhotoHint(label, Date.now()); }} src={url} unoptimized /> : <span aria-label="Aucune photo de profil" role="img">{label.slice(0, 1).toUpperCase()}</span>}
    </div>
    {editable ? <div className="flex min-w-0 flex-col gap-2">
      <label className="text-sm font-medium" htmlFor={`photo-${kind}-${id ?? "me"}`}>Photo de profil</label>
      <input accept="image/jpeg,image/png,image/webp" className="max-w-full text-sm" disabled={pending} id={`photo-${kind}-${id ?? "me"}`} onChange={(event) => setFile(event.target.files?.[0] ?? null)} ref={fileInput} type="file" />
      <p className="text-xs text-muted-foreground">JPEG, PNG ou WebP, jusqu’à 1 Mo.</p>
      <div className="flex flex-wrap gap-2">
        <Button disabled={!file || pending} onClick={save} type="button">{pending ? "Enregistrement…" : "Enregistrer la photo"}</Button>
        {hasPhoto ? <Button disabled={pending} onClick={remove} type="button" variant="outline">Supprimer la photo</Button> : null}
      </div>
      {message ? <p aria-live="polite" className="text-sm" role="status">{message}</p> : null}
    </div> : null}
  </div>;
}
