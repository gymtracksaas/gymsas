"use client";

import { useId, useRef, useState, type FormEvent, type RefObject } from "react";
import { StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Dialog, DialogActions, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { useSurroundingUnsavedChanges } from "@/components/unsaved-changes";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { cn } from "@/lib/utils";
import { markDashboardDataChanged } from "@/lib/view-data/route-freshness";
import {
  allowedDetails,
  checkedText,
  detailLabels,
  messageLabels,
  messageText,
  textLength,
  textLimit,
  type DetailKey,
  type MessageKey,
  type MessageText,
  type SavedText,
  type TextField,
} from "../_components/member-message/message-templates";
import { messageLanguages, type MessageLanguage } from "../_components/member-message/texts";
import { UNCERTAIN_RESTORE_MESSAGE, UNCERTAIN_SAVE_MESSAGE, type RestoreTextAction, type SaveTextAction } from "./contracts";
import { sampleMessage } from "./sample-message";

function insertDetail(field: HTMLTextAreaElement | null, detail: DetailKey) {
  if (!field) return;
  field.focus();
  field.setRangeText(`{${detail}}`, field.selectionStart, field.selectionEnd, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

function TextEditor({ field, input, label, lang, limit, details, name, onChange, problem, readOnly, rows }: {
  details: readonly DetailKey[];
  field: string;
  input: RefObject<HTMLTextAreaElement | null>;
  label: string;
  lang: string | undefined;
  limit: number;
  name: TextField;
  onChange: (text: string) => void;
  problem: string;
  readOnly: boolean;
  rows: number;
}) {
  const id = useId();
  const length = textLength(field);
  return (
    <div className="space-y-2">
      <FieldLabel htmlFor={id}>{label}</FieldLabel>
      <textarea
        aria-describedby={problem ? `${id}-problem ${id}-length` : `${id}-length`}
        aria-invalid={problem ? true : undefined}
        className={cn(operationalFieldClass, "block h-auto resize-y py-2 aria-invalid:border-danger-foreground")}
        dir="auto"
        id={id}
        lang={lang}
        name={name}
        onChange={(event) => onChange(event.target.value)}
        readOnly={readOnly}
        ref={input}
        rows={rows}
        value={field}
      />
      {problem ? <p className="text-sm font-medium text-danger-foreground wrap-anywhere" id={`${id}-problem`} role="alert">{problem}</p> : null}
      <p className={cn("text-sm tabular-nums", length > limit ? "text-danger-foreground" : "text-muted-foreground")} id={`${id}-length`}>
        {length} / {limit} caractères
      </p>
      <div aria-label={`Ajouter un détail : ${label}`} className="flex flex-wrap gap-2" role="group">
        {details.map((detail) => (
          <Button disabled={readOnly} key={detail} onClick={() => insertDetail(input.current, detail)} size="operational" type="button" variant="outline">
            {detailLabels[detail]}
          </Button>
        ))}
      </div>
    </div>
  );
}

export function MessageTextForm({ language, message, onBusyChange, onEdited, onReplaced, organizationId, organizationName, readOnly, restoreAction, saveAction, saved }: {
  language: MessageLanguage;
  message: MessageKey;
  onBusyChange: (busy: boolean) => void;
  onEdited: () => void;
  onReplaced: (saved: SavedText | null) => void;
  organizationId: string;
  organizationName: string;
  readOnly: boolean;
  restoreAction: RestoreTextAction;
  saveAction: SaveTextAction;
  saved: SavedText | null;
}) {
  const guard = useSurroundingUnsavedChanges();
  const bodyInput = useRef<HTMLTextAreaElement>(null);
  const closingInput = useRef<HTMLTextAreaElement>(null);
  const restoreButton = useRef<HTMLButtonElement>(null);
  const [draft, setDraft] = useState<{ body: string | null; closing: string | null }>({ body: null, closing: null });
  const [problem, setProblem] = useState<{ field: TextField | null; text: string } | null>(null);
  const [asking, setAsking] = useState(false);
  const [restoreProblem, setRestoreProblem] = useState("");
  const [busy, setBusy] = useState(false);

  const shown = messageText(saved ? [saved] : [], message, language);
  const body = draft.body ?? shown.body;
  const closing = draft.closing ?? shown.closing ?? "";
  const isReceipt = message === "receipt";
  const current: MessageText = { body, closing: isReceipt ? closing : null };
  const chosen = messageLanguages.find(({ key }) => key === language);
  const preview = sampleMessage(organizationName, message, language, current);
  const problemOf = (field: TextField) => problem?.field === field ? problem.text : "";
  const shared = { details: allowedDetails[message], lang: chosen?.lang, limit: textLimit(message), readOnly: readOnly || busy };

  function work(active: boolean) {
    setBusy(active);
    onBusyChange(active);
  }

  function edit(field: TextField, text: string) {
    setDraft((latest) => ({ ...latest, [field]: text }));
    setProblem(null);
    onEdited();
  }

  function refuse(field: TextField | null, text: string) {
    setProblem({ field, text });
    if (field) (field === "body" ? bodyInput : closingInput).current?.focus();
  }

  function finish(replacement: SavedText | null, revision: string | null) {
    setDraft({ body: null, closing: null });
    setProblem(null);
    onReplaced(replacement);
    guard?.saved();
    markDashboardDataChanged({ sessionRevision: revision, organizationId });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || readOnly) return;
    onEdited();
    const checked = checkedText(message, current);
    if (!checked.ok) return refuse(checked.field, checked.problem);
    const revision = currentSessionRevision();
    setProblem(null);
    work(true);
    const result = await saveAction(organizationId, message, language, checked.text)
      .catch(() => ({ ok: false as const, message: UNCERTAIN_SAVE_MESSAGE, field: undefined }));
    if (currentSessionRevision() !== revision) return;
    work(false);
    if (result.ok) finish(result.saved, revision);
    else refuse(result.field ?? null, result.message);
  }

  async function restore() {
    if (busy) return;
    const revision = currentSessionRevision();
    setRestoreProblem("");
    work(true);
    const result = await restoreAction(organizationId, message, language)
      .catch(() => ({ ok: false as const, message: UNCERTAIN_RESTORE_MESSAGE }));
    if (currentSessionRevision() !== revision) return;
    work(false);
    if (!result.ok) {
      setRestoreProblem(result.message);
      return;
    }
    finish(null, revision);
    setAsking(false);
  }

  return (
    <>
      <form aria-busy={busy} className="space-y-5" noValidate onSubmit={save} ref={guard?.track}>
        <StatusPill label={saved ? "Texte de votre salle" : "Texte par défaut"} tone={saved ? "positive" : "neutral"} />
        <TextEditor
          {...shared}
          field={body}
          input={bodyInput}
          label={isReceipt ? "Début du message" : "Texte du message"}
          name="body"
          onChange={(text) => edit("body", text)}
          problem={problemOf("body")}
          rows={isReceipt ? 3 : 6}
        />
        {isReceipt ? (
          <>
            <p className="text-sm text-muted-foreground">Le reçu est ajouté ici, avec le montant, les dates et le numéro.</p>
            <TextEditor
              {...shared}
              field={closing}
              input={closingInput}
              label="Fin du message (facultatif)"
              name="closing"
              onChange={(text) => edit("closing", text)}
              problem={problemOf("closing")}
              rows={3}
            />
          </>
        ) : null}
        <section aria-label="Aperçu" className="space-y-1.5">
          <p className="text-sm font-medium">Aperçu avec un membre inventé</p>
          <p className="min-h-11 rounded-lg border border-border bg-muted px-3 py-2 text-sm whitespace-pre-line wrap-anywhere" dir="auto" lang={preview ? chosen?.lang : undefined}>
            {preview || "Écrivez un texte pour voir l’aperçu."}
          </p>
        </section>
        {problem && !problem.field ? <p className="text-sm text-danger-foreground" role="alert">{problem.text}</p> : null}
        {readOnly ? null : (
          <DialogActions>
            {saved ? (
              <Button
                disabled={busy}
                onClick={() => {
                  setRestoreProblem("");
                  setAsking(true);
                }}
                ref={restoreButton}
                size="operational"
                type="button"
                variant="outline"
              >
                Rétablir le texte par défaut
              </Button>
            ) : null}
            <Button aria-disabled={busy || undefined} className="aria-disabled:opacity-50" size="operational" type="submit">{busy ? "Enregistrement…" : "Enregistrer"}</Button>
          </DialogActions>
        )}
      </form>
      <Dialog open={asking} onOpenChange={(open) => { if (!busy) setAsking(open); }}>
        <DialogContent
          lang="fr-MA"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            (restoreButton.current ?? bodyInput.current)?.focus();
          }}
          onPointerDownOutside={(event) => event.preventDefault()}
        >
          <DialogHeader
            closeDisabled={busy}
            description={`Le texte de votre salle pour « ${messageLabels[message]} » (${chosen?.label}) sera effacé. Les autres textes ne changent pas.`}
            title="Rétablir le texte par défaut ?"
          />
          {restoreProblem ? <p className="mt-2 text-sm text-danger-foreground" role="alert">{restoreProblem}</p> : null}
          <div className="mt-5">
            <DialogActions>
              <Button disabled={busy} onClick={() => setAsking(false)} size="operational" type="button" variant="outline">Annuler</Button>
              <Button aria-disabled={busy || undefined} className="aria-disabled:opacity-50" onClick={restore} size="operational" type="button">{busy ? "Enregistrement…" : "Rétablir"}</Button>
            </DialogActions>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
