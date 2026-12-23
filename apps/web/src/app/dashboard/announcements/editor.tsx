"use client";

import { useCallback, useEffect, useRef, useState } from "react";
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
import type { historyPage } from "./contracts";

type Items = ReturnType<typeof historyPage>["items"];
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
  const [siteIds, setSiteIds] = useState<string[] | null>(null);
  const [deadline, setDeadline] = useState("");
  const [dateError, setDateError] = useState(false);
  const [expiration, setExpiration] = useState<Awaited<ReturnType<typeof previewExpiration>>>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const siteNames = (ids: string[] | null) => ids === null ? "Tous mes sites"
    : ids.map(id => sites.find(site => site.id === id)?.name ?? "Site indisponible").join(", ");
  const [dialog, setDialog] = useState<"publish" | Items[number] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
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

  if (expired) return <p role="alert">Session modifiée. Rechargez la page.</p>;

  async function confirm() {
    if (busy || !dialog) return;
    if (currentSessionRevision() !== revision) return setExpired(true);
    setBusy(true);
    setFailed(false);
    setNotice(null);
    const publishing = dialog === "publish";
    const ok = await submitAnnouncement(organizationId, revision, publishing
      ? { kind: "publish", priority, title, body, siteIds, expiresAt: expiration?.iso ?? null, key: key.current ??= crypto.randomUUID() }
      : { kind: "withdraw", id: dialog.id }).catch(() => false);
    if (ok) {
      if (publishing) {
        key.current = null;
        setTitle("");
        setBody("");
        setPriority("normal");
        setSiteIds(null);
        setDeadline("");
        setDateError(false);
        saved();
      }
      setNotice(publishing ? "Annonce publiée : " + title.trim() : "Annonce retirée : " + dialog.title);
      confirmed.current = true;
      setFailed(false);
      setBusy(false);
      setDialog(null);
      notifyAnnouncementChange(organizationId);
      router.refresh();
      return;
    }
    setFailed(true);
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
        <form ref={attachForm} onChange={() => setNotice(null)} onSubmit={async event => {
          event.preventDefault();
          if (busy || !title.trim() || !body.trim() || siteIds?.length === 0) return;
          setPreviewFailed(false);
          setBusy(true);
          try {
            const next = deadline ? await previewExpiration(deadline) : null;
            if (deadline && !next) return setDateError(true);
            setExpiration(next);
            returnFocusTo.current = previewButton.current;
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
            <fieldset className="space-y-2 text-sm" onChange={() => { key.current = null; }}>
              <legend className="font-medium">Destinataires · {organizationName}</legend>
              <label className="flex items-center gap-2">
                <input type="radio" name="scope" value="all" checked={siteIds === null} onChange={() => setSiteIds(null)} />
                Tous mes sites
              </label>
              <label className="flex items-center gap-2">
                <input type="radio" name="scope" value="selected" checked={siteIds !== null} onChange={() => setSiteIds([])} />
                Choisir un ou plusieurs sites
              </label>
              {siteIds && <div className="max-h-48 space-y-2 overflow-auto rounded-lg border p-3">
                {sites.map(site => <label key={site.id} className="flex items-center gap-2 break-words">
                  <input type="checkbox" name="siteIds" value={site.id} checked={siteIds.includes(site.id)}
                    onChange={event => setSiteIds(event.target.checked ? [...siteIds, site.id] : siteIds.filter(id => id !== site.id))} />
                  {site.name}
                </label>)}
                {siteIds.length > 100 && <p role="alert">Sélectionnez au maximum 100 sites.</p>}
                {!siteIds.length && <p className="text-muted-foreground">Sélectionnez au moins un site.</p>}
              </div>}
            </fieldset>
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
              <Button ref={previewButton} type="submit" disabled={busy || siteIds?.length === 0 || (siteIds?.length ?? 0) > 100 || !title.trim() || !body.trim()}>Vérifier avant de publier</Button>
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
            <p className="text-sm text-muted-foreground">
              {item.priority === "important" && <strong>Importante · </strong>}{siteNames(item.siteIds)}{item.expiresAt && " · Expiration le " + item.expirationLabel}
            </p>
            <h3 className="font-semibold break-words">{item.title}</h3>
            <p className="text-sm whitespace-pre-wrap break-words">{item.body}</p>
            {!item.withdrawnAt && !item.expired ? (
              <Button variant="outline" className="self-start" onClick={event => { returnFocusTo.current = event.currentTarget; setDialog(item); }}>Retirer</Button>
            ) : null}
          </Card>
        ))}
      </section>
      <Dialog open={dialog !== null} onOpenChange={open => {
        if (!open && !busy) { setDialog(null); setFailed(false); }
      }}>
        <DialogContent className="space-y-4" onCloseAutoFocus={event => {
          event.preventDefault();
          (confirmed.current ? noticeRef.current : returnFocusTo.current)?.focus();
          confirmed.current = false;
        }}>
          <DialogTitle className="text-xl font-semibold">{dialog === "publish" ? "Publier cette annonce ?" : "Retirer cette annonce ?"}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {dialog === "publish" ? organizationName + " · " + siteNames(siteIds)
              + (priority === "important" ? " · Importante" : " · Normale")
              + (expiration ? " · Expiration le " + expiration.label + " (Casablanca)" : " · Sans expiration")
              : "Cette annonce ne sera plus visible au prochain chargement. Elle restera dans votre historique."}
          </DialogDescription>
          <h3 className="font-semibold break-words">{dialog === "publish" ? title.trim() : dialog?.title}</h3>
          <p className="max-h-60 overflow-auto text-sm whitespace-pre-wrap break-words">{dialog === "publish" ? body.trim() : dialog?.body}</p>
          {failed ? <p role="alert" className="text-destructive">Opération non confirmée. Réessayez sans modifier le message.</p> : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button disabled={busy} variant="outline" onClick={() => { setDialog(null); setFailed(false); }}>Annuler</Button>
            <Button disabled={busy} variant={dialog === "publish" ? "default" : "destructive"} onClick={confirm}>
              {busy ? "En cours…" : dialog === "publish" ? "Publier" : "Confirmer le retrait"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
