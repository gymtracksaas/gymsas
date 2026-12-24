"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { useSurroundingUnsavedChanges, useUnsavedChanges } from "@/components/unsaved-changes";
import { notifyAnnouncementChange } from "@/lib/announcements/refresh";
import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";
import { previewExpiration, submitAnnouncement } from "./actions";
import { countRecipients } from "./audience-actions";
import { AudienceField, AudienceSummary, RecipientCount, type ChosenTargets } from "./audience-field";
import { maximumTargets, type Audience, type AudienceKind, type historyPage } from "./contracts";
import { Readings } from "./readings";

type Items = ReturnType<typeof historyPage>["items"];
const noTargets: ChosenTargets = { sites: [], roles: [], people: [] };

export function AnnouncementEditor({ organizationId, organizationName, revision, items, sites }: {
  sites: { id: string; name: string }[];
  organizationId: string; organizationName: string; revision: string | null; items: Items;
}) {
  const router = useRouter();
  const surrounding = useSurroundingUnsavedChanges();
  const own = useUnsavedChanges();
  const guard = surrounding ?? own;
  const { track, saved } = guard;
  const attachForm = useCallback((form: HTMLFormElement | null) => track(form, { locale: "fr", markSubmittedOnSubmit: false }), [track]);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [priority, setPriority] = useState<"normal" | "important">("normal");
  const [kind, setKind] = useState<AudienceKind>("everyone");
  const [chosen, setChosen] = useState(noTargets);
  const targets = kind === "everyone" ? [] : chosen[kind];
  const chosenOk = kind === "everyone" || (targets.length > 0 && targets.length <= maximumTargets);
  const audience = useMemo<Audience>(() => kind === "everyone" ? { kind } : { kind, ids: chosen[kind].map(({ id }) => id) }, [kind, chosen]);
  const [started, setStarted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [counted, setCounted] = useState<{ audience: Audience; attempt: number; recipients: number | null } | null>(null);
  const recipients = counted?.audience === audience && counted.attempt === attempt ? counted.recipients : undefined;
  const [deadline, setDeadline] = useState("");
  const [dateError, setDateError] = useState(false);
  const [expiration, setExpiration] = useState<Awaited<ReturnType<typeof previewExpiration>>>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [dialog, setDialog] = useState<"publish" | Items[number] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<"refused" | "unconfirmed" | null>(null);
  const [expired, setExpired] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const key = useRef<string | null>(null);
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const previewButton = useRef<HTMLButtonElement>(null);
  const returnFocusTo = useRef<HTMLElement | null>(null);
  const confirmed = useRef(false);

  useEffect(() => {
    function check() {
      if (currentSessionRevision() !== revision) setExpired(true);
    }
    check();
    return observeSessionRevision(check);
  }, [revision]);

  useEffect(() => {
    if (!started || !chosenOk) return;
    let current = true;
    const timer = setTimeout(async () => {
      const result = await countRecipients(organizationId, revision, audience).catch(() => null);
      if (current) setCounted({ audience, attempt, recipients: result });
    }, 300);
    return () => { current = false; clearTimeout(timer); };
  }, [started, chosenOk, organizationId, revision, audience, attempt]);

  if (expired) return <p role="alert">Session modifiée. Rechargez la page.</p>;

  async function confirm() {
    if (busy || !dialog) return;
    if (currentSessionRevision() !== revision) return setExpired(true);
    setBusy(true);
    setFailed(null);
    setNotice(null);
    const publishing = dialog === "publish";
    const outcome = await submitAnnouncement(organizationId, revision, publishing
      ? { kind: "publish", priority, title, body, audience, expiresAt: expiration?.iso ?? null, key: key.current ??= crypto.randomUUID() }
      : { kind: "withdraw", id: dialog.id }).catch(() => "unconfirmed" as const);
    if (outcome === "done") {
      if (publishing) {
        key.current = null;
        setTitle("");
        setBody("");
        setPriority("normal");
        setKind("everyone");
        setChosen(noTargets);
        setStarted(false);
        setDeadline("");
        setDateError(false);
        saved();
      }
      setNotice(publishing ? "Annonce publiée : " + title.trim() : "Annonce retirée : " + dialog.title);
      confirmed.current = true;
      setFailed(null);
      setBusy(false);
      setDialog(null);
      notifyAnnouncementChange(organizationId);
      router.refresh();
      return;
    }
    setFailed(outcome);
    setBusy(false);
  }

  return (
    <div className="grid items-start gap-6 xl:grid-cols-2">
      {notice ? (
        <p ref={noticeRef} role="status" tabIndex={-1}
          className="flex min-w-0 scroll-mt-24 items-start gap-2.5 rounded-lg border border-success-border bg-success px-4 py-3 text-sm text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none xl:col-span-2">
          <CheckCircle2 aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 break-words">{notice}</span>
        </p>
      ) : null}
      <Card className="gap-4 p-5">
        <h2 className="text-lg font-semibold">Nouvelle annonce</h2>
        <form ref={attachForm} onChange={() => { setNotice(null); setStarted(true); }} onSubmit={async event => {
          event.preventDefault();
          if (busy || !title.trim() || !body.trim() || !chosenOk) return;
          setPreviewFailed(false);
          setBusy(true);
          try {
            const next = deadline ? await previewExpiration(deadline) : null;
            if (deadline && !next) return setDateError(true);
            setExpiration(next);
            returnFocusTo.current = previewButton.current;
            setAttempt(previous => previous + 1);
            setDialog("publish");
          } catch {
            setPreviewFailed(true);
          } finally {
            setBusy(false);
          }
        }}>
          <fieldset disabled={busy} className="min-w-0 space-y-4">
            <label className="grid gap-2 text-sm font-medium">Titre
              <Input name="title" required maxLength={150} value={title} placeholder="Ex. Horaires de Ramadan"
                onChange={event => { key.current = null; setTitle(event.target.value); }} />
            </label>
            <label className="grid gap-2 text-sm font-medium">Message
              <textarea name="body" required maxLength={4000} rows={6} value={body}
                className="resize-y rounded-lg border border-input bg-background p-3 font-normal focus-visible:ring-2 focus-visible:ring-ring"
                onChange={event => { key.current = null; setBody(event.target.value); }} />
            </label>
            <AudienceField organizationId={organizationId} organizationName={organizationName} revision={revision} sites={sites}
              kind={kind} chosen={chosen}
              onKindChange={next => { key.current = null; setKind(next); }}
              onChosenChange={(changed, next) => { key.current = null; setChosen(previous => ({ ...previous, [changed]: next })); }} />
            {started && chosenOk ? <RecipientCount kind={kind} count={recipients} onRetry={() => setAttempt(attempt + 1)} /> : null}
            <fieldset className="space-y-2 text-sm">
              <legend className="font-medium">Priorité</legend>
              <div className="flex flex-wrap gap-5">
                {(["normal", "important"] as const).map(value => (
                  <label key={value} className="flex items-center gap-2">
                    <input type="radio" name="priority" value={value} checked={priority === value}
                      onChange={() => { key.current = null; setPriority(value); }} />
                    {value === "normal" ? "Normale" : "Importante"}
                  </label>
                ))}
              </div>
              <p className="text-muted-foreground">La dernière annonce importante active apparaît aussi sur l’accueil des destinataires.</p>
            </fieldset>
            <label className="grid gap-2 text-sm font-medium">Expiration facultative (heure de Casablanca)
              <Input name="deadline" type="datetime-local" value={deadline} aria-invalid={dateError}
                onChange={event => { key.current = null; setDateError(false); setDeadline(event.target.value); }} />
            </label>
            {dateError && <p role="alert" className="text-sm text-destructive">Choisissez une heure future valide et non ambiguë à Casablanca.</p>}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm text-muted-foreground">{body.length} / 4 000</span>
              <Button ref={previewButton} type="submit" disabled={busy || !chosenOk || !title.trim() || !body.trim()}>Vérifier avant de publier</Button>
            </div>
            {previewFailed && <p role="alert">Vérification impossible. Réessayez.</p>}
          </fieldset>
        </form>
      </Card>
      <section className="min-w-0 space-y-3" aria-label="Historique des annonces">
        <h2 className="text-lg font-semibold">Historique</h2>
        {!items.length ? <p className="text-muted-foreground">Aucune annonce publiée.</p> : null}
        {items.map(item => (
          <Card key={item.id} className="gap-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <time dateTime={item.publishedAt}>{item.publishedLabel}</time>
              <span className={item.withdrawnAt || item.expired ? undefined : "font-medium text-primary"}>
                {item.withdrawnAt ? "Retirée le " + item.withdrawnLabel : item.expired ? "Expirée" : "Active"}
              </span>
            </div>
            <div className="text-sm text-muted-foreground">
              {item.priority === "important" && <strong>Importante · </strong>}<AudienceSummary {...item.audience} />{item.expiresAt && " · Expiration le " + item.expirationLabel}
            </div>
            <h3 className="font-semibold break-words">{item.title}</h3>
            <p className="text-sm whitespace-pre-wrap break-words">{item.body}</p>
            <Readings organizationId={organizationId} revision={revision} announcementId={item.id} title={item.title} readings={item.readings} />
            {!item.withdrawnAt && !item.expired ? (
              <Button variant="outline" className="self-start" onClick={event => { returnFocusTo.current = event.currentTarget; setDialog(item); }}>Retirer</Button>
            ) : null}
          </Card>
        ))}
      </section>
      <Dialog open={dialog !== null} onOpenChange={open => {
        if (!open && !busy) { setDialog(null); setFailed(null); }
      }}>
        <DialogContent className="space-y-4" onCloseAutoFocus={event => {
          event.preventDefault();
          (confirmed.current ? noticeRef.current : returnFocusTo.current)?.focus();
          confirmed.current = false;
        }}>
          <DialogTitle className="text-xl font-semibold">{dialog === "publish" ? "Publier cette annonce ?" : "Retirer cette annonce ?"}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {dialog === "publish" ? organizationName + (priority === "important" ? " · Importante" : " · Normale")
              + (expiration ? " · Expiration le " + expiration.label + " (Casablanca)" : " · Sans expiration")
              : "Cette annonce ne sera plus visible au prochain chargement. Elle restera dans votre historique."}
          </DialogDescription>
          <h3 className="font-semibold break-words">{dialog === "publish" ? title.trim() : dialog?.title}</h3>
          {dialog === "publish" ? (
            <div className="max-h-40 space-y-2 overflow-auto text-sm">
              <AudienceSummary kind={kind} targets={targets} />
              <RecipientCount kind={kind} count={recipients} onRetry={() => setAttempt(attempt + 1)} />
            </div>
          ) : null}
          <p className="max-h-60 overflow-auto text-sm whitespace-pre-wrap break-words">{dialog === "publish" ? body.trim() : dialog?.body}</p>
          {failed ? <p role="alert" className="text-destructive">
            {failed === "refused" ? "Demande refusée, rien n’a changé. Vérifiez les destinataires et l’expiration."
              : "Opération non confirmée. Réessayez sans modifier l’annonce."}
          </p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button disabled={busy} variant="outline" onClick={() => { setDialog(null); setFailed(null); }}>Annuler</Button>
            <Button disabled={busy || (dialog === "publish" && (recipients == null || (kind === "people" && recipients === 0)))} variant={dialog === "publish" ? "default" : "destructive"} onClick={confirm}>
              {busy ? "En cours…" : dialog === "publish" ? "Publier" : "Confirmer le retrait"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
