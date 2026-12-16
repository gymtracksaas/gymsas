"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { notifyAnnouncementChange } from "@/lib/announcements/refresh";
import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";
import { submitAnnouncement } from "./actions";
import type { historyPage } from "./contracts";

type Items = ReturnType<typeof historyPage>["items"];
const dateFormat = new Intl.DateTimeFormat("fr-MA", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Africa/Casablanca",
});

export function AnnouncementEditor({ organizationId, organizationName, revision, items }: {
  organizationId: string; organizationName: string; revision: string | null; items: Items;
}) {
  const router = useRouter();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [dialog, setDialog] = useState<"publish" | Items[number] | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const key = useRef<string | null>(null);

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
    const publishing = dialog === "publish";
    const ok = await submitAnnouncement(organizationId, revision, publishing
      ? { kind: "publish", title, body, key: key.current ??= crypto.randomUUID() }
      : { kind: "withdraw", id: dialog.id }).catch(() => false);
    if (ok) {
      if (publishing) {
        key.current = null;
        setTitle("");
        setBody("");
      }
      setFailed(false);
      setBusy(false);
      setDialog(null);
      notifyAnnouncementChange();
      router.refresh();
      return;
    }
    setFailed(true);
    setBusy(false);
  }

  return (
    <div className="grid items-start gap-6 xl:grid-cols-2">
      <Card className="gap-4 p-5">
        <h2 className="text-lg font-semibold">Nouvelle annonce</h2>
        <form className="space-y-4" onSubmit={event => {
          event.preventDefault();
          if (title.trim() && body.trim()) setDialog("publish");
        }}>
          <label className="grid gap-2 text-sm font-medium">Titre
            <Input required maxLength={150} value={title} placeholder="Ex. Horaires de Ramadan"
              onChange={event => { key.current = null; setTitle(event.target.value); }} />
          </label>
          <label className="grid gap-2 text-sm font-medium">Message
            <textarea required maxLength={4000} rows={6} value={body}
              className="resize-y rounded-lg border border-input bg-background p-3 font-normal focus-visible:ring-2 focus-visible:ring-ring"
              onChange={event => { key.current = null; setBody(event.target.value); }} />
          </label>
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-muted-foreground">{body.length} / 4 000</span>
            <Button type="submit" disabled={busy || !title.trim() || !body.trim()}>Aperçu</Button>
          </div>
        </form>
      </Card>
      <section className="min-w-0 space-y-3" aria-label="Historique des annonces">
        <h2 className="text-lg font-semibold">Historique</h2>
        {!items.length ? <p className="text-muted-foreground">Aucune annonce publiée.</p> : null}
        {items.map(item => (
          <Card key={item.id} className="gap-3 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
              <time dateTime={item.publishedAt}>{dateFormat.format(new Date(item.publishedAt))}</time>
              <span className={item.withdrawnAt ? undefined : "font-medium text-primary"}>
                {item.withdrawnAt ? "Retirée le " + dateFormat.format(new Date(item.withdrawnAt)) : "Active"}
              </span>
            </div>
            <h3 className="font-semibold break-words">{item.title}</h3>
            <p className="text-sm whitespace-pre-wrap break-words">{item.body}</p>
            {!item.withdrawnAt ? (
              <Button variant="outline" className="self-start" onClick={() => setDialog(item)}>Retirer</Button>
            ) : null}
          </Card>
        ))}
      </section>
      <Dialog open={dialog !== null} onOpenChange={open => {
        if (!open && !busy) { setDialog(null); setFailed(false); }
      }}>
        <DialogContent className="space-y-4">
          <DialogTitle className="text-xl font-semibold">{dialog === "publish" ? "Publier cette annonce ?" : "Retirer cette annonce ?"}</DialogTitle>
          <DialogDescription className="text-sm text-muted-foreground">
            {dialog === "publish" ? "Visible par tout le personnel autorisé de " + organizationName + ", toutes salles confondues."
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
