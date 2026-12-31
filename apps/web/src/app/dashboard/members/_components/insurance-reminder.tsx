"use client";

import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { checkInsuranceReminder } from "../insurance-reminder-action";
import { checkedInsurancePhone, type ReminderDetails } from "../insurance-reminder-check";
import { useRef, useState, useTransition } from "react";
import { formatSiteDate } from "@/lib/format";
import { insuranceEnglish } from "../../_components/member-message/english";
import { whatsappDigits, whatsappHref } from "../../_components/member-message/link";

const languages = ["fr", "darija", "en"] as const;
type Language = (typeof languages)[number];
export function InsuranceReminder(props: ReminderDetails & { organizationId: string; memberId: string }) {
  const { name, phone, summary: { endsOn: end } } = props;
  const router = useRouter();
  const panel = useRef<HTMLDetailsElement>(null);
  const [pending, startTransition] = useTransition();
  const [notice, setNotice] = useState("");
  const [language, setLanguage] = useState<Language>("fr");
  const date = end ? formatSiteDate(end) : null;
  const messages: Record<Language, string> = {
    fr: `Bonjour ${name}, ${date ? `votre assurance arrive ou est arrivée à échéance le ${date}.` : "votre assurance n’est pas encore enregistrée."} Merci de passer à l’accueil pour la régler.`,
    darija: `Salam ${name}, ${date ? `l’assurance dyalek katsali wla salat nhar ${date}.` : "l’assurance dyalek mazal ma tsjlat."} 3afak douz 3nd l’accueil bach tkhlessha.`,
    en: insuranceEnglish.reminder(name, date),
  };
  const validPhone = phone && whatsappDigits(phone);
  function openWhatsapp() {
    const revision = currentSessionRevision();
    setNotice("");
    startTransition(async () => {
      const current = await checkInsuranceReminder(props.organizationId, props.memberId).catch(() => null);
      if (!panel.current?.open || revision !== currentSessionRevision()) return;
      if (!current) {
        setNotice("Vérification impossible. Vérifiez votre accès et réessayez.");
        return;
      }
      const checkedPhone = current === "access-changed" ? null : checkedInsurancePhone(props, current);
      const href = checkedPhone && whatsappHref(checkedPhone, messages[language]);
      if (!href) {
        setNotice("La fiche a changé. Vérifiez les informations actualisées avant de réessayer.");
        router.refresh();
        return;
      }
      window.location.assign(href);
    });
  }

  return <details ref={panel} className="relative z-10 max-w-md space-y-2 text-sm break-words">
    <summary className="cursor-pointer font-medium">Rappel d’assurance WhatsApp</summary>
    <label className="block">Langue
      <select disabled={pending} className="ml-2 rounded-md border bg-background p-1" value={language} onChange={event => {
        const next = languages.find(value => value === event.target.value); if (next) setLanguage(next);
      }}>
        <option value="fr">Français</option><option value="darija">Darija</option><option value="en">English</option>
      </select>
    </label>
    <p className="rounded-md border p-2 break-words" dir="ltr">{messages[language]}</p>
    {validPhone ? <Button className="h-auto min-h-11 max-w-full whitespace-normal" disabled={pending} onClick={openWhatsapp} size="operational" type="button">
      {pending ? "Vérification…" : "Ouvrir WhatsApp"}
    </Button> : <p className="text-muted-foreground">Aucun numéro WhatsApp valide.</p>}
    <p role="status">{notice}</p>
  </details>;
}
