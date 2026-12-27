"use client";

import { Suspense, useCallback, useEffect, useEffectEvent, useLayoutEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Skeleton } from "@/components/ui/skeleton";
import { FormFieldsSkeleton } from "./loading-skeletons";

function PendingForm({ label, reveal }: { label: string; reveal: () => void }) {
  useEffect(() => {
    const timer = setTimeout(reveal, 300);
    return () => clearTimeout(timer);
  }, [reveal]);

  return <div className="space-y-4">
    <p className="sr-only" role="status">{label}</p>
    <div aria-hidden="true">
      <Skeleton className="mb-4 h-7 w-56 max-w-full" />
      <FormFieldsSkeleton fields={4} />
    </div>
  </div>;
}

function ReadyForm({ reveal, children }: { reveal: () => void; children: ReactNode }) {
  useLayoutEffect(reveal, [reveal]);
  return children;
}

export function DeferredFormDialog({ children, pendingLabel = "Chargement du formulaire", onDismiss, renderDialog }: {
  children: ReactNode;
  pendingLabel?: string;
  onDismiss: () => void;
  renderDialog: (open: boolean, content: ReactNode) => ReactNode;
}) {
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const reveal = useCallback(() => setOpen(true), []);
  const createHost = useCallback((anchor: HTMLSpanElement | null) => {
    if (anchor) setHost((current) => current ?? anchor.ownerDocument.createElement("div"));
  }, []);
  const attachHost = useCallback((container: HTMLDivElement | null) => {
    if (host && container) container.append(host);
  }, [host]);
  const dismissPending = useEffectEvent(onDismiss);

  useEffect(() => {
    if (open) return;
    const cancel = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) dismissPending();
    };
    document.addEventListener("keydown", cancel);
    return () => document.removeEventListener("keydown", cancel);
  }, [open]);

  return <>
    <span hidden ref={createHost} />
    {host && createPortal(
      <Suspense fallback={<PendingForm label={pendingLabel} reveal={reveal} />}>
        <ReadyForm reveal={reveal}>{children}</ReadyForm>
      </Suspense>,
      host,
    )}
    {renderDialog(open, <div ref={attachHost} />)}
  </>;
}
