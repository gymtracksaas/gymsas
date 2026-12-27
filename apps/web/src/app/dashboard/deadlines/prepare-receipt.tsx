"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { parseCheckoutRead } from "./checkout-response";
import type { ReceiptMembership } from "./collection-receipt";

const FAILURE = "Le reçu n’a pas pu être préparé. Le paiement est bien enregistré.";

export function PrepareReceipt({ organizationId, membershipId, onReady, onRefused }: {
  organizationId: string;
  membershipId: string;
  onReady: (membership: ReceiptMembership) => void;
  onRefused: () => void;
}) {
  const [loading, setLoading] = useState(false);
  const [notice, setNotice] = useState("");
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function prepare() {
    if (loading) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setNotice("");
    try {
      const response = await fetch("/dashboard/deadlines/checkout-read", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ organizationId, kind: "receipt", id: membershipId }),
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("Receipt read failed");
      const payload: unknown = await response.json();
      const result = parseCheckoutRead(payload);
      if (controller.signal.aborted) return;
      if (result.ok && result.kind === "receipt") return onReady(result.membership);
      if (!result.ok && result.failure === "forbidden") onRefused();
      setNotice(FAILURE);
    } catch {
      if (!controller.signal.aborted) setNotice(FAILURE);
    }
    if (!controller.signal.aborted) setLoading(false);
  }

  return <div className="my-3 flex flex-col items-start gap-2">
    <Button aria-busy={loading} disabled={loading} onClick={prepare} size="operational" type="button" variant="outline">
      {loading ? "Préparation…" : notice ? "Réessayer" : "Préparer le reçu WhatsApp"}
    </Button>
    <p className="text-sm text-danger-foreground empty:sr-only" role="alert">{notice}</p>
  </div>;
}
