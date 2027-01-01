"use client";
import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  readMemberAnswers,
  saveMemberAnswer,
  resolveMemberAnswer,
} from "./actions";
import {
  answerLabels,
  reasonLabels,
  type Answer,
  type Reason,
  type AnswersPage,
  type LastAnswer,
} from "./contracts";

export function AnswerSummary({ answer }: { answer?: LastAnswer | null }) {
  return answer ? (
    <span className="block text-xs text-muted-foreground">
      {answerLabels[answer.answer]} · {answer.actorName} ·{" "}
      <time dateTime={answer.createdAt}>
        {new Date(answer.createdAt).toLocaleDateString("fr-MA", {
          timeZone: "Africa/Casablanca",
        })}
      </time>
    </span>
  ) : null;
}

export function MemberAnswerDialog({
  organizationId,
  memberId,
  canRecord,
  archived = false,
}: {
  organizationId: string;
  memberId: string;
  canRecord: boolean;
  archived?: boolean;
}) {
  const router = useRouter(),
    dialog = useRef<HTMLDialogElement>(null),
    trigger = useRef<HTMLButtonElement>(null);
  const [page, setPage] = useState<AnswersPage | null>(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [answer, setAnswer] = useState<Answer>("will_pay"),
    [reason, setReason] = useState<Reason | "">(""),
    [note, setNote] = useState(""),
    [confirm, setConfirm] = useState(false),
    [confirmedRequest, setConfirmedRequest] = useState<string | null>(null),
    [request, setRequest] = useState("");
  async function load(offset = 0) {
    setBusy(true);
    setError("");
    try {
      const result = await readMemberAnswers(organizationId, memberId, offset);
      if (result.ok)
        setPage((prev) =>
          offset && prev
            ? { ...result.data, items: [...prev.items, ...result.data.items] }
            : result.data,
        );
      else setError(result.message);
    } catch {
      setError("Chargement impossible.");
    } finally {
      setBusy(false);
    }
  }
  function open() {
    setPage(null);
    setError("");
    setAnswer("will_pay");
    setReason("");
    setNote("");
    setConfirm(false);
    setConfirmedRequest(null);
    setRequest(crypto.randomUUID());
    dialog.current?.showModal();
    void load();
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || !canRecord || !page || (answer === "not_returning" && !confirm))
      return;
    setBusy(true);
    setError("");
    try {
      const r = await saveMemberAnswer(organizationId, memberId, {
        id: request,
        answer,
        reason: answer === "not_returning" && reason ? reason : null,
        note,
        confirmArchive:
          answer === "not_returning" && page.canArchive && confirm,
        confirmRunningMembership: answer === "not_returning" && page.canArchive && confirmedRequest === request,
      });
      if (r.ok) {
        setConfirmedRequest(null);
        setRequest(crypto.randomUUID());
        setNote("");
        setConfirm(false);
        router.refresh();
        await load();
      } else setError(r.message);
    } catch {
      setError("Résultat inconnu, vérifiez l’historique.");
    } finally {
      setBusy(false);
    }
  }
  async function resolve(id: string, archive: boolean) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const r = await resolveMemberAnswer(
        organizationId,
        memberId,
        id,
        archive,
        archive && confirmedRequest === id,
      );
      if (r.ok) {
        setConfirmedRequest(null);
        router.refresh();
        await load();
      } else setError(r.message);
    } catch {
      setError("Résultat inconnu, vérifiez l’historique.");
    } finally {
      setBusy(false);
    }
  }
  const field =
    "w-full rounded-md border border-border bg-background p-2 text-sm";
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="min-h-11 rounded-md border border-border px-3 py-2 text-sm font-medium"
        onClick={open}
      >
        {canRecord && !archived
          ? "Réponse du membre"
          : "Historique des réponses"}
      </button>
      <dialog
        ref={dialog}
        onClose={() => trigger.current?.focus()}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        className="fixed inset-0 m-auto max-h-[90dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl border border-border bg-background p-5 text-foreground shadow-xl backdrop:bg-black/50"
        aria-label="Réponse du membre"
      >
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold">Réponse du membre</h2>
          <button
            type="button"
            disabled={busy}
            onClick={() => dialog.current?.close()}
            className="min-h-11 rounded-md border border-border px-3 py-2 text-sm"
          >
            Fermer
          </button>
        </div>
        {busy ? (
          <p role="status" className="mt-3 text-sm">
            Chargement…
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-3 text-sm text-destructive">
            {error}
          </p>
        ) : null}
        {!page && !busy ? (
          <button
            type="button"
            onClick={() => void load()}
            className="mt-3 underline"
          >
            Réessayer
          </button>
        ) : null}
        {page && canRecord && !archived ? (
          <form className="mt-4 grid gap-3" onSubmit={submit}>
            <label className="grid gap-1 text-sm">
              Réponse
              <select
                className={field}
                value={answer}
                disabled={busy}
                onChange={(e) => {
                  setAnswer(e.target.value as Answer);
                  setConfirmedRequest(null);
                  setConfirm(false);
                  setRequest(crypto.randomUUID());
                }}
              >
                {Object.entries(answerLabels).map(([v, label]) => (
                  <option key={v} value={v}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            {answer === "not_returning" ? (
              <>
                <label className="grid gap-1 text-sm">
                  Motif (facultatif)
                  <select
                    className={field}
                    value={reason}
                    disabled={busy}
                    onChange={(e) => setReason(e.target.value as Reason | "")}
                  >
                    <option value="">Non précisé</option>
                    {Object.entries(reasonLabels).map(([v, label]) => (
                      <option key={v} value={v}>
                        {label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex min-h-11 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    disabled={busy}
                    checked={confirm}
                    onChange={(e) => setConfirm(e.target.checked)}
                  />
                  {page.canArchive
                    ? "Confirmer l’archivage du membre"
                    : "Confirmer la réponse et prévenir le responsable"}
                </label>
              </>
            ) : null}
            <label className="grid gap-1 text-sm">
              Note (facultative)
              <textarea
                className={field}
                maxLength={500}
                rows={2}
                value={note}
                disabled={busy}
                onChange={(e) => setNote(e.target.value)}
                aria-describedby="answer-privacy"
              />
            </label>
            <p id="answer-privacy" className="text-xs text-muted-foreground">
              Notez uniquement les faits utiles. Ne saisissez aucune information
              de santé.
            </p>
            {answer === "not_returning" && page.canArchive ? (
              <label className="flex min-h-11 items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={confirmedRequest === request}
                  onChange={(e) => setConfirmedRequest(e.target.checked ? request : null)}
                />
                Confirmer aussi si un abonnement est en cours
              </label>
            ) : null}
            <button
              type="submit"
              className="min-h-11 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground"
              disabled={busy || (answer === "not_returning" && !confirm)}
            >
              Enregistrer
            </button>
          </form>
        ) : null}
        {page ? (
          <section className="mt-5 grid gap-2" aria-label="Historique">
            <h3 className="font-medium">Historique</h3>
            {!page.items.length ? (
              <p className="text-sm text-muted-foreground">
                Aucune réponse enregistrée.
              </p>
            ) : (
              page.items.map((row) => (
                <article
                  key={row.id}
                  className="grid gap-1 rounded-md border border-border p-3 text-sm"
                >
                  <AnswerSummary answer={row} />
                  {row.answer === "not_returning" ? (
                    <p>
                      {row.reason ? reasonLabels[row.reason] : "Non précisé"}
                    </p>
                  ) : null}
                  {row.note ? <p className="break-words">{row.note}</p> : null}
                  {row.state === "pending" && page.canResolve ? (
                    <>
                      <p>En attente de votre décision</p>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          disabled={busy}
                          checked={confirmedRequest === row.id}
                          onChange={(e) => setConfirmedRequest(e.target.checked ? row.id : null)}
                        />
                        Confirmer si abonnement en cours
                      </label>
                      <div className="flex flex-wrap gap-2">
                        <button
                          disabled={busy}
                          type="button"
                          className="min-h-11 underline"
                          onClick={() => void resolve(row.id, true)}
                        >
                          Archiver
                        </button>
                        <button
                          disabled={busy}
                          type="button"
                          className="min-h-11 underline"
                          onClick={() => void resolve(row.id, false)}
                        >
                          Garder le membre
                        </button>
                      </div>
                    </>
                  ) : null}
                </article>
              ))
            )}
            {page.hasMore ? (
              <button
                className="underline"
                disabled={busy}
                type="button"
                onClick={() => void load(page.items.length)}
              >
                Afficher plus
              </button>
            ) : null}
          </section>
        ) : null}
      </dialog>
    </>
  );
}
