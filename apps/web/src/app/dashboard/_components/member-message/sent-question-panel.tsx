"use client";

import { useEffect, useId, useRef, type Ref } from "react";
import { Button } from "@/components/ui/button";

export function SentQuestionPanel({ busy, onNotSent, onSent, opening, ref, uncertain }: {
  busy: boolean;
  onNotSent: () => void;
  onSent: () => void;
  opening: number;
  ref: Ref<HTMLDivElement>;
  uncertain: boolean;
}) {
  const titleId = useId();
  const title = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    title.current?.focus();
  }, [opening]);

  return (
    <div aria-busy={busy} aria-labelledby={titleId} className="space-y-3 rounded-lg border border-border bg-muted px-4 py-3" ref={ref} role="group">
      <p className="text-sm font-medium outline-none" id={titleId} ref={title} tabIndex={-1}>Avez-vous envoyé le message ?</p>
      <div className="flex flex-wrap gap-2">
        <Button aria-disabled={busy || undefined} className="aria-disabled:opacity-50" onClick={onSent} size="operational" type="button">
          {uncertain ? "Réessayer l’enregistrement" : "Message envoyé"}
        </Button>
        {uncertain ? null : (
          <Button aria-disabled={busy || undefined} className="aria-disabled:opacity-50" onClick={onNotSent} size="operational" type="button" variant="outline">Pas envoyé</Button>
        )}
      </div>
    </div>
  );
}
