"use client";

import { CheckCircle2 } from "lucide-react";
import { useEffect, useRef } from "react";

import { Alert } from "@/components/ui/alert";

export function PlanCreatedBanner({ planId, planName }: { planId: string; planName: string }) {
  const bannerRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    const focusBanner = () => {
      const element = bannerRef.current;
      if (element && document.activeElement !== element) {
        element.focus({ preventScroll: true });
      }
    };
    focusBanner();
    const frame = requestAnimationFrame(focusBanner);

    const url = new URL(window.location.href);
    if (url.searchParams.has("created")) {
      url.searchParams.delete("created");
      const search = url.searchParams.toString();
      window.history.replaceState(null, "", `${url.pathname}${search ? `?${search}` : ""}${url.hash}`);
    }

    return () => cancelAnimationFrame(frame);
  }, [planId]);

  return (
    <Alert
      ref={bannerRef}
      role="status"
      tabIndex={-1}
      className="flex items-start gap-2.5 border-success-border bg-success px-4 py-3 text-success-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">
        Formule créée : <strong className="font-semibold">{planName}</strong>
      </span>
    </Alert>
  );
}
