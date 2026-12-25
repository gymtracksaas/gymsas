"use client";

import { useEffect, useRef, useState, type PointerEvent } from "react";

import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { CENTERED_CROP, MAX_ZOOM, dragCrop, drawCrop, exportCrop, openPhoto, type PhotoCrop } from "./photo-crop";

const PREVIEW_EDGE = 512;
const SLIDERS = [
  { key: "zoom", label: "Zoom", min: 1, max: MAX_ZOOM },
  { key: "x", label: "Position horizontale", min: 0, max: 1 },
  { key: "y", label: "Position verticale", min: 0, max: 1 },
] as const;

export default function PhotoCropDialog({ file, onClose, onCloseAutoFocus, onSave }: {
  file: File;
  onClose: () => void;
  onCloseAutoFocus: () => void;
  onSave: (photo: Blob) => Promise<string | null>;
}) {
  const preview = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; x: number; y: number } | null>(null);
  const [photo, setPhoto] = useState<HTMLCanvasElement | null>(null);
  const [crop, setCrop] = useState<PhotoCrop>(CENTERED_CROP);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    openPhoto(file).then(
      (opened) => { if (active) setPhoto(opened); },
      () => { if (active) setError("Cette photo ne peut pas être ouverte. Choisissez une autre image JPEG, PNG ou WebP."); },
    );
    return () => { active = false; };
  }, [file]);

  useEffect(() => {
    if (photo && preview.current) drawCrop(preview.current, photo, crop);
  }, [photo, crop]);

  const save = async () => {
    if (!photo || pending) return;
    setPending(true);
    setError(null);
    try {
      setError(await onSave(await exportCrop(photo, crop)));
    } catch {
      setError("Impossible de préparer cette photo. Choisissez-en une autre.");
    } finally {
      setPending(false);
    }
  };

  const move = (event: PointerEvent<HTMLCanvasElement>) => {
    const start = drag.current;
    if (!photo || pending || !start || start.id !== event.pointerId) return;
    const delta = { x: event.clientX - start.x, y: event.clientY - start.y };
    const viewport = event.currentTarget.clientWidth;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
    setCrop((current) => dragCrop(photo, current, delta, viewport));
  };

  return <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
    <DialogContent onCloseAutoFocus={(event) => { event.preventDefault(); onCloseAutoFocus(); }}>
      <DialogTitle className="text-lg font-semibold">Ajuster la photo</DialogTitle>
      <DialogDescription className="mt-1 text-sm text-muted-foreground">Déplacez la photo ou utilisez les réglages, puis enregistrez.</DialogDescription>
      <div className="mt-4 flex flex-col gap-4">
        {photo ? <>
          <canvas
            aria-label="Aperçu de la photo recadrée"
            className="mx-auto aspect-square w-full max-w-64 cursor-grab touch-none rounded-full border border-border bg-muted active:cursor-grabbing"
            height={PREVIEW_EDGE}
            onPointerCancel={() => { drag.current = null; }}
            onPointerDown={(event) => {
              drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={move}
            onPointerUp={() => { drag.current = null; }}
            ref={preview}
            role="img"
            width={PREVIEW_EDGE}
          />
          <div>
            {SLIDERS.map(({ key, label, min, max }) => <label className="flex min-h-11 items-center gap-3 text-sm font-medium" key={key}>
              <span className="w-36 shrink-0">{label}</span>
              <input
                aria-valuetext={`${Math.round(crop[key] * 100)} %`}
                className="h-11 min-w-0 flex-1 accent-primary"
                disabled={pending}
                max={max}
                min={min}
                onChange={(event) => { const value = event.currentTarget.valueAsNumber; setCrop((current) => ({ ...current, [key]: value })); }}
                step={0.01}
                type="range"
                value={crop[key]}
              />
            </label>)}
          </div>
        </> : error ? null : <p className="py-16 text-center text-sm text-muted-foreground" role="status">Ouverture de la photo…</p>}
        {error ? <p className="text-sm text-destructive" role="alert">{error}</p> : null}
        <div className="flex flex-wrap justify-end gap-2">
          <Button className="min-h-11" disabled={pending} onClick={onClose} type="button" variant="outline">Annuler</Button>
          {photo ? <Button className="min-h-11" disabled={pending} onClick={save} type="button">{pending ? "Enregistrement…" : "Enregistrer"}</Button> : null}
        </div>
      </div>
    </DialogContent>
  </Dialog>;
}
