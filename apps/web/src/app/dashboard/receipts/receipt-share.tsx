"use client";

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { messageLanguages, type MessageLanguage } from "../_components/member-message/texts";
import { isLongMessage, whatsappDigits } from "../_components/member-message/link";
import { BLOCKED_WINDOW_MESSAGE } from "../_components/member-message/message-state";
import { useSessionEnd } from "../_components/member-message/use-session-end";
import { createWhatsappOpener, openEmptyWindow } from "../_components/member-message/window-flow";
import { detailedReceiptText, type DetailedReceipt } from "./contracts";
import { refreshReceipt, receiptRecipient } from "./actions";
import { openCheckedReceipt, refusedNotice, type ReceiptCheck } from "./share-check";

function SessionWatch({ revision, onEnd }: { revision: string | null; onEnd: () => void }) {
  useSessionEnd(revision, onEnd);
  return null;
}

export function ReceiptShare({ organizationId, receipt, immediate = false }: {
  organizationId: string; receipt: DetailedReceipt; immediate?: boolean;
}) {
  const [open,setOpen] = useState(false);
  const [shown,setShown] = useState<DetailedReceipt | null>(null);
  const [language,setLanguage] = useState<MessageLanguage>("fr");
  const [notice,setNotice] = useState("");
  const [checking,setChecking] = useState(false);
  const [retry,setRetry] = useState(false);
  const [blockedHref,setBlockedHref] = useState("");
  const [revision,setRevision] = useState<string | null>(null);
  const [opener] = useState(createWhatsappOpener);
  const attempt = useRef(0);
  const message = shown ? detailedReceiptText(shown,language) : "";
  const phone = shown?.phone ?? null;
  const long = isLongMessage(phone,message);

  const close = useCallback(() => {
    attempt.current += 1;
    opener.cancel();
    setOpen(false);
    setShown(null);
    setChecking(false);
    setNotice("");
    setBlockedHref("");
  }, [opener]);

  useEffect(() => () => opener.cancel(), [opener]);

  async function read(): Promise<ReceiptCheck> {
    if (!immediate) return refreshReceipt(organizationId,receipt.receiptNumber);
    const answer = await receiptRecipient(organizationId,receipt.memberId);
    return answer.result === "ready" ? { result: "ready", receipt: { ...receipt, phone: answer.phone } } : answer;
  }

  async function prepare() {
    attempt.current += 1;
    const current = attempt.current;
    setRevision(currentSessionRevision());
    setShown(null);
    setNotice("");
    setRetry(false);
    setBlockedHref("");
    setOpen(true);
    setChecking(true);
    const answer = await read().catch((): ReceiptCheck => ({ result: "unavailable" }));
    if (attempt.current !== current) return;
    setChecking(false);
    if (answer.result === "ready") setShown(answer.receipt);
    else {
      setNotice(refusedNotice(answer));
      setRetry(answer.result === "unavailable");
    }
  }

  async function openWhatsapp(event: MouseEvent<HTMLButtonElement>) {
    if (!shown || checking || event.detail > 1) return;
    setNotice("");
    setBlockedHref("");
    setChecking(true);
    const { result, latest } = await openCheckedReceipt({
      opener, shown, message: long ? "" : message, openWindow: openEmptyWindow, read,
      isCurrent: () => currentSessionRevision() === revision,
    });
    if (result.kind === "ignored") return;
    setChecking(false);
    if (result.kind === "opened") setNotice("WhatsApp est ouvert dans une autre fenêtre. Vérifiez le message avant de l’envoyer.");
    else if (result.kind === "closed") setNotice("La fenêtre a été fermée. Sélectionnez de nouveau Ouvrir WhatsApp.");
    else if (result.kind === "blocked") {
      setBlockedHref(result.href);
      setNotice(BLOCKED_WINDOW_MESSAGE);
    } else {
      setNotice(refusedNotice(result.outcome));
      if (result.outcome.result !== "unavailable") setShown(latest);
    }
  }

  return <>
    <Button type="button" variant="outline" onClick={prepare} disabled={open}>Copier / WhatsApp</Button>
    {open ? <SessionWatch revision={revision} onEnd={close} /> : null}
    <Dialog open={open} onOpenChange={next => { if (!next) close(); }}>
      <DialogContent>
        <DialogHeader title={shown?.cancelledAt ? "Annulé" : "Partager le reçu"} description="Vérifiez le texte avant de l’envoyer." />
        {shown ? <>
          <label className="block text-sm">Langue
            <select className="block w-full rounded border bg-background p-2" disabled={checking} value={language} onChange={event => {
              const value = messageLanguages.find(item => item.key === event.target.value);
              if (value) setLanguage(value.key);
              setBlockedHref("");
            }}>{messageLanguages.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select>
          </label>
          <textarea aria-label="Texte du reçu" readOnly value={message} className="min-h-56 w-full resize-y rounded border bg-background p-2 text-sm" />
          <Button type="button" variant="outline" onClick={async () => {
            try { await navigator.clipboard.writeText(message); setNotice("Reçu copié."); }
            catch { setNotice("Sélectionnez et copiez le texte manuellement."); }
          }}>Copier le reçu</Button>
          {phone && whatsappDigits(phone) ? <>
            <p className="text-sm">Téléphone : {phone}</p>
            {long ? <p className="text-sm">Copiez le texte puis collez-le dans WhatsApp.</p> : null}
            <Button type="button" className="aria-disabled:opacity-50" aria-disabled={checking || undefined} onClick={openWhatsapp}>Ouvrir WhatsApp</Button>
          </> : <p className="text-sm">Aucun numéro accessible pour ce membre.</p>}
        </> : null}
        <p aria-live="polite" className="text-sm empty:sr-only" role="status">{checking ? "Vérification…" : notice}</p>
        {retry && !shown && !checking ? <Button type="button" variant="outline" onClick={prepare}>Réessayer</Button> : null}
        {blockedHref ? <Button asChild variant="outline">
          <a href={blockedHref} rel="noopener noreferrer" target="_blank">Ouvrir WhatsApp dans un nouvel onglet</a>
        </Button> : null}
      </DialogContent>
    </Dialog>
  </>;
}
