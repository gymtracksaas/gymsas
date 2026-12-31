"use client";

import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { messageLanguages, type MessageLanguage } from "../_components/member-message/texts";
import { isLongMessage, whatsappDigits, whatsappHref } from "../_components/member-message/link";
import { detailedReceiptText, type DetailedReceipt } from "./contracts";
import { refreshReceipt, receiptRecipient } from "./actions";

export function ReceiptShare({ organizationId, receipt, immediate = false }: {
  organizationId: string; receipt: DetailedReceipt; immediate?: boolean;
}) {
  const [open,setOpen] = useState(false);
  const [fresh,setFresh] = useState<DetailedReceipt | null>(null);
  const [language,setLanguage] = useState<MessageLanguage>("fr");
  const [notice,setNotice] = useState("");
  const [pending,startTransition] = useTransition();
  const message = fresh ? detailedReceiptText(fresh,language) : "";
  const phone = fresh?.phone ?? null;
  const long = isLongMessage(phone,message);
  function prepare() {
    setFresh(null); setNotice(""); setOpen(true);
    startTransition(async () => {
      try {
        const checked = immediate ? { receipt: { ...receipt, phone: await receiptRecipient(organizationId,receipt.memberId) } } :
          await refreshReceipt(organizationId,receipt.receiptNumber);
        setFresh(checked?.receipt ?? null);
        if (!checked) setNotice("Vérification impossible. Réessayez.");
        else if (!checked.receipt) setNotice("Ce reçu n’est plus accessible.");
      } catch { setNotice("Vérification impossible. Réessayez."); }
    });
  }
  return <>
    <Button type="button" variant="outline" onClick={prepare} disabled={pending}>Copier / WhatsApp</Button>
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent>
        <DialogHeader title={fresh?.cancelledAt ? "Annulé" : "Partager le reçu"} description="Vérifiez le texte avant de l’envoyer." />
        {pending ? <p role="status">Vérification du reçu…</p> : null}
        {fresh ? <>
          <label className="block text-sm">Langue
            <select className="block w-full rounded border bg-background p-2" value={language} onChange={event => {
              const value = messageLanguages.find(item => item.key === event.target.value);
              if (value) setLanguage(value.key);
            }}>{messageLanguages.map(item => <option key={item.key} value={item.key}>{item.label}</option>)}</select>
          </label>
          <textarea aria-label="Texte du reçu" readOnly value={message} className="min-h-56 w-full resize-y rounded border bg-background p-2 text-sm" />
          <Button type="button" variant="outline" onClick={async () => {
            try { await navigator.clipboard.writeText(message); setNotice("Reçu copié."); }
            catch { setNotice("Sélectionnez et copiez le texte manuellement."); }
          }}>Copier le reçu</Button>
          {phone && whatsappDigits(phone) ? <>
            {long ? <p className="text-sm">Copiez le texte puis collez-le dans WhatsApp.</p> : null}
            <a className="rounded border p-2 text-center font-medium" target="_blank" rel="noopener noreferrer"
              href={long ? whatsappHref(phone,"") : whatsappHref(phone,message)}>Ouvrir WhatsApp</a>
          </> : <p className="text-sm">Aucun numéro accessible pour ce membre.</p>}
        </> : null}
        {notice ? <p role="status">{notice}</p> : null}
      </DialogContent>
    </Dialog>
  </>;
}
