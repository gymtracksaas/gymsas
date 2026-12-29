"use client";

import { useRef, useState } from "react";
import { FieldLabel } from "@/components/ui/field";
import { NativeSelect } from "@/components/ui/select";
import { UnsavedChangesScope, useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { cn } from "@/lib/utils";
import { messageKeys, messageLabels, savedText, type MessageKey, type SavedText } from "../_components/member-message/message-templates";
import { messageLanguages, type MessageLanguage } from "../_components/member-message/texts";
import type { RestoreTextAction, SaveTextAction } from "./contracts";
import { MessageTextForm } from "./message-text-form";

const descriptions: Record<MessageKey, string> = {
  welcome: "Après une inscription, depuis le reçu.",
  ending: "Pour un membre dont l’abonnement se termine bientôt.",
  comeback: "Pour un membre dont l’abonnement est terminé.",
  unpaid: "Pour un membre qui doit encore un montant.",
  receipt: "Après un paiement. Le montant, les dates et le numéro sont toujours ajoutés.",
  closure: "Pour un membre dont l’abonnement est prolongé après une fermeture de la salle.",
};

type EditorProps = {
  organizationId: string;
  organizationName: string;
  readOnly: boolean;
  received: SavedText[];
  restoreAction: RestoreTextAction;
  saveAction: SaveTextAction;
};

function Editor({ received, ...form }: EditorProps) {
  const guard = useSurroundingUnsavedChanges();
  const heading = useRef<HTMLHeadingElement>(null);
  const [latest, setLatest] = useState(received);
  const [texts, setTexts] = useState(received);
  const [message, setMessage] = useState<MessageKey>("welcome");
  const [language, setLanguage] = useState<MessageLanguage>("fr");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");

  if (latest !== received) {
    setLatest(received);
    setTexts(received);
  }

  function leaveText(change: () => void) {
    if (busy) return;
    const apply = () => {
      setNotice("");
      change();
    };
    if (guard) guard.run(apply);
    else apply();
  }

  function chooseMessage(next: MessageKey) {
    leaveText(() => {
      setMessage(next);
      requestAnimationFrame(() => heading.current?.focus());
    });
  }

  function replaceText(saved: SavedText | null) {
    setTexts((current) => [
      ...current.filter((text) => text.message !== message || text.language !== language),
      ...(saved ? [saved] : []),
    ]);
    setNotice(saved ? "Texte enregistré." : "Texte par défaut rétabli.");
  }

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[20rem_minmax(0,1fr)]">
      <ul aria-label="Messages de la salle" className="divide-y divide-border overflow-hidden rounded-3xl border border-border bg-card">
        {messageKeys.map((key) => (
          <li key={key}>
            <button
              aria-disabled={busy || undefined}
              aria-pressed={key === message}
              className={cn(
                "block min-h-11 w-full px-4 py-3.5 text-left outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset sm:px-5",
                key === message ? "bg-muted" : "hover:bg-muted/60",
              )}
              onClick={() => chooseMessage(key)}
              type="button"
            >
              <span className="block font-medium">{messageLabels[key]}</span>
              <span className="mt-1 block text-sm text-muted-foreground">{descriptions[key]}</span>
            </button>
          </li>
        ))}
      </ul>

      <section aria-labelledby="message-text-heading" className="min-w-0 space-y-5 rounded-3xl border border-border bg-card p-4 sm:p-6">
        <h2 className="text-lg font-semibold outline-none" id="message-text-heading" ref={heading} tabIndex={-1}>{messageLabels[message]}</h2>
        <div className="space-y-1.5 sm:max-w-xs">
          <FieldLabel htmlFor="message-text-language">Langue du message</FieldLabel>
          <NativeSelect
            disabled={busy}
            id="message-text-language"
            onChange={(event) => {
              const next = messageLanguages.find(({ key }) => key === event.target.value);
              if (next) leaveText(() => setLanguage(next.key));
            }}
            value={language}
          >
            {messageLanguages.map(({ key, label, lang }) => <option key={key} lang={lang} value={key}>{label}</option>)}
          </NativeSelect>
        </div>
        <MessageTextForm
          {...form}
          key={`${message}:${language}`}
          language={language}
          message={message}
          onBusyChange={setBusy}
          onEdited={() => setNotice("")}
          onReplaced={replaceText}
          saved={savedText(texts, message, language)}
        />
        <p className="text-sm empty:sr-only" role="status">{busy ? "Enregistrement…" : notice}</p>
      </section>
    </div>
  );
}

export function MessagesEditor(props: EditorProps) {
  return <UnsavedChangesScope><Editor {...props} /></UnsavedChangesScope>;
}
