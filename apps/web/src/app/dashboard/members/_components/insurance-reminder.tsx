"use client";

import { useState } from "react";
import { formatSiteDate } from "@/lib/format";
import { whatsappDigits, whatsappHref } from "../../_components/member-message/link";

const languages = ["fr", "darija", "en"] as const;
type Language = (typeof languages)[number];
export function InsuranceReminder({ name, phone, end }: { name: string; phone: string | null; end: string | null }) {
  const [language, setLanguage] = useState<Language>("fr");
  const date = end ? formatSiteDate(end) : null;
  const messages: Record<Language, string> = {
    fr: `Bonjour ${name}, ${date ? `votre assurance arrive ou est arrivée à échéance le ${date}.` : "votre assurance n’est pas encore enregistrée."} Merci de passer à l’accueil pour la régler.`,
    darija: `سلام ${name}، ${date ? `التأمين ديالك كيسالي ولا سالا نهار ${date}.` : "التأمين ديالك مازال ما تسجلش."} عافاك دوز عند الاستقبال باش تخلصو.`,
    en: `Hello ${name}, ${date ? `your insurance is due or expired on ${date}.` : "your insurance has not been recorded yet."} Please visit reception to arrange payment.`,
  };
  const validPhone = phone && whatsappDigits(phone);
  return <details className="max-w-md space-y-2 text-sm">
    <summary className="cursor-pointer font-medium">Rappel d’assurance WhatsApp</summary>
    <label className="block">Langue
      <select className="ml-2 rounded-md border bg-background p-1" value={language} onChange={event => {
        const next = languages.find(value => value === event.target.value); if (next) setLanguage(next);
      }}>
        <option value="fr">Français</option><option value="darija">Darija</option><option value="en">English</option>
      </select>
    </label>
    <p className="rounded-md border p-2 break-words" dir={language === "darija" ? "rtl" : "ltr"}>{messages[language]}</p>
    {validPhone && phone ? <a className="font-medium underline" href={whatsappHref(phone, messages[language])} target="_blank" rel="noopener noreferrer">Ouvrir WhatsApp</a>
      : <p className="text-muted-foreground">Aucun numéro WhatsApp valide.</p>}
  </details>;
}
