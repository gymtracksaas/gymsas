"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef } from "react";
import { Button } from "@/components/ui/button";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import { confirmReminderAction } from "../../members/actions";
import type { ChangeDraft, MessageDraft } from "./sent-question";

export function SentQuestionPanel({ blocked, confirming, draft, memberId, membershipId, onConfirming, onDenied, onDraft, onNotice, onSaved, opening, organizationId, returnFocus, revision }: {
  blocked: boolean;
  confirming: boolean;
  draft: MessageDraft;
  memberId: string;
  membershipId: string;
  onConfirming: (confirming: boolean) => void;
  onDenied: (notice: string, reason: "session" | "access") => void;
  onDraft: ChangeDraft;
  onNotice: (notice: string) => void;
  onSaved?: () => void;
  opening: number;
  organizationId: string;
  returnFocus: (saved: boolean) => void;
  revision: string | null;
}) {
  const titleId = useId();
  const title = useRef<HTMLParagraphElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const router = useRouter();
  const busy = blocked || confirming;
  const uncertain = draft.asked === "uncertain";

  useEffect(() => {
    if (opening) title.current?.focus();
  }, [opening]);

  function leave(saved: boolean) {
    if (panel.current?.contains(document.activeElement)) returnFocus(saved);
    onDraft((current) => ({ ...current, asked: null }));
  }

  function answerNotSent() {
    if (busy) return;
    draft.question.dismiss();
    leave(false);
    onNotice("Rien n’a été enregistré.");
  }

  function showSavedReminder() {
    if (window.location.pathname.endsWith(`/dashboard/members/${memberId}`)) router.refresh();
    else markDashboardDataChanged({ sessionRevision: revision, organizationId });
  }

  async function confirmSent() {
    if (busy) return;
    onConfirming(true);
    onNotice("");
    const answer = await draft.question.confirm((key, reminder) => confirmReminderAction(organizationId, membershipId, key, reminder));
    if (answer.kind === "ignored" || currentSessionRevision() !== revision) return;
    onConfirming(false);
    if (answer.kind === "saved") {
      leave(true);
      onNotice("Rappel enregistré.");
      showSavedReminder();
      onSaved?.();
      return;
    }
    onNotice(answer.notice);
    if (answer.open) {
      if (answer.uncertain) onDraft((current) => ({ ...current, asked: "uncertain" }));
      return;
    }
    leave(false);
    if (answer.reason === "session" || answer.reason === "access") onDenied(answer.notice, answer.reason);
  }

  return (
    <div aria-busy={busy} aria-labelledby={titleId} className="space-y-3 rounded-lg border border-border bg-muted px-4 py-3" ref={panel} role="group">
      <p className="text-sm font-medium outline-none" id={titleId} ref={title} tabIndex={-1}>Avez-vous envoyé le message ?</p>
      <div className="flex flex-wrap gap-2">
        <Button aria-disabled={busy || undefined} className="aria-disabled:opacity-50" onClick={confirmSent} size="operational" type="button">
          {uncertain ? "Réessayer l’enregistrement" : "Message envoyé"}
        </Button>
        {uncertain ? null : (
          <Button aria-disabled={busy || undefined} className="aria-disabled:opacity-50" onClick={answerNotSent} size="operational" type="button" variant="outline">Pas envoyé</Button>
        )}
      </div>
    </div>
  );
}
