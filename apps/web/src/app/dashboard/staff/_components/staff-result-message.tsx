"use client";

import { AlertCircle, CheckCircle2 } from "lucide-react";
import { useEffect, useRef } from "react";

export type StaffResultTone = "success" | "error" | "warning";

const TONE_CLASS: Record<StaffResultTone, string> = {
  success: "border-success-border bg-success text-success-foreground",
  error: "border-danger-border bg-danger/50 text-danger-foreground",
  warning: "border-warning-border bg-warning/40 text-warning-foreground",
};

const TONE_LABEL: Record<StaffResultTone, string> = {
  success: "Réussi :",
  error: "Non enregistré :",
  warning: "Résultat inconnu :",
};

export function StaffResultMessage({ tone, title, message, focusOnMount = false, className = "", id }: {
  tone: StaffResultTone;
  title?: string;
  message: string;
  focusOnMount?: boolean;
  className?: string;
  id?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOnMount) ref.current?.focus({ preventScroll: false });
  }, [focusOnMount, message]);
  const Icon = tone === "success" ? CheckCircle2 : AlertCircle;
  return (
    <div
      className={`flex items-start gap-2.5 rounded-lg border px-4 py-3 text-sm leading-relaxed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background ${TONE_CLASS[tone]} ${className}`}
      id={id}
      ref={ref}
      role={tone === "success" ? "status" : "alert"}
      tabIndex={-1}
    >
      <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 break-words">
        {title ? <p className="font-semibold">{title}</p> : null}
        <p><span className="sr-only">{TONE_LABEL[tone]} </span>{message}</p>
      </div>
    </div>
  );
}
