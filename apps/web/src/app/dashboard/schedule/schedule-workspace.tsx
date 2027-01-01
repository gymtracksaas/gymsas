"use client";
import { useState, useRef, useEffect } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { RequestComposer } from "./schedule-requests";
import { mutateSchedule } from "./actions";
import { addDay, type Week, type Shift } from "./contracts";
const control =
  "min-h-11 rounded-md border border-border bg-background px-3 py-2 text-sm";
const primary =
  "min-h-11 rounded-md bg-primary px-3 py-2 text-sm text-primary-foreground font-medium";
function staffLabel(name: string, id: string) {
  return name === "Personnel" ? `Personnel · ${id.slice(-6)}` : name;
}
function label(day: string) {
  return new Date(day + "T12:00:00Z").toLocaleDateString("fr-MA", {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: "UTC",
  });
}
export function ScheduleWorkspace({
  organizationId,
  siteId,
  week,
  sites,
  initial,
}: {
  organizationId: string;
  siteId: string;
  week: string;
  sites: readonly { id: string; name: string }[];
  initial: Week;
}) {
  const router = useRouter(),
    { schedule, canEdit, canConfigure } = initial;
  const days = Array.from({ length: 7 }, (_, i) => addDay(week, i));
  const [active, setActive] = useState(week),
    [busy, setBusy] = useState(false),
    [uncertain, setUncertain] = useState(false),
    [error, setError] = useState(""),
    [form, setForm] = useState(false),
    [chosen, setChosen] = useState<Shift | null>(null),
    [requestShift,setRequestShift]=useState<Shift|null>(null),
    [staff, setStaff] = useState(schedule.staff[0]?.id ?? ""),
    [day, setDay] = useState(week),
    [start, setStart] = useState("08:00"),
    [end, setEnd] = useState("16:00"),
    [weekly, setWeekly] = useState(false),
    [future, setFuture] = useState(false),
    [remove, setRemove] = useState(false),
    [reason,setReason]=useState(""),
    [id, setId] = useState("");
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (form) {
      formRef.current?.focus();
      formRef.current?.scrollIntoView({ block: "start" });
    }
  }, [form]);
  const link = (site: string, w: string) =>
    `/dashboard/schedule?organization=${encodeURIComponent(organizationId)}&site=${encodeURIComponent(site)}&week=${w}`;
  async function act(
    operation: Parameters<typeof mutateSchedule>[1],
    body: Record<string, unknown>,
  ) {
    if (busy || uncertain) return;
    setBusy(true);
    setError("");
    try {
      const result = await mutateSchedule(organizationId, operation, body);
      if (result.ok) {
        setForm(false);
        router.refresh();
      } else {
        setUncertain(result.uncertain);
        setError(result.message);
      }
    } catch {
      setUncertain(true);
      setError("Résultat inconnu. Rechargez avant de réessayer.");
    } finally {
      setBusy(false);
    }
  }
  if (uncertain) {
    return (
      <div className="grid gap-3">
        <p role="alert">{error}</p>
        <button type="button" className={control} onClick={() => window.location.reload()}>
          Recharger le planning
        </button>
      </div>
    );
  }
  function open(shift: Shift | null) {
    setRequestShift(null);
    setChosen(shift);
    setStaff(shift?.staffId ?? schedule.staff[0]?.id ?? "");
    setDay(shift?.day ?? active);
    setStart(shift?.start ?? "08:00");
    setEnd(shift?.end ?? "16:00");
    setWeekly(false);
    setFuture(false);
    setRemove(false);
    setReason("");
    setId(crypto.randomUUID());
    setError("");
    setForm(true);
  }
  const people = [
    ...schedule.staff,
    ...schedule.shifts
      .filter((s) => !schedule.staff.some((p) => p.id === s.staffId))
      .map((s) => ({ id: s.staffId, name: s.staffName }))
      .filter((s, i, a) => a.findIndex((p) => p.id === s.id) === i),
  ];
  function chip(shift: Shift) {
    return (
      <div
        key={`${shift.id}:${shift.day}`}
        className="grid gap-1 rounded-md border border-border bg-muted p-2 text-xs"
      >
        <span className="font-medium">
          {shift.start} – {shift.end}
          {shift.end < shift.start ? " (+1 j)" : ""}
        </span>
        {shift.weekly ? <span>Chaque semaine</span> : null}
        {shift.needsReplacement ? (
          <span role="status" className="text-destructive">
            À remplacer
          </span>
        ) : null}
        {shift.overlaps.map((o, i) => (
          <span key={i} className="text-destructive">
            Chevauchement : {o.siteName}, {label(o.day)} {o.start}–{o.end}
          </span>
        ))}
        {canEdit||(initial.canEditOwn&&initial.actorStaffId===shift.staffId) ? (
          <button
            type="button"
            className="min-h-11 text-left underline"
            disabled={busy}
            onClick={() => open(shift)}
          >
            Modifier / retirer
          </button>
        ) : null}
        {canConfigure||initial.actorStaffId===shift.staffId?<Link className="min-h-11 text-left underline" prefetch={false} href={`/dashboard/schedule?organization=${organizationId}&view=history&series=${shift.seriesId}&person=${shift.staffId}`}>Historique</Link>:null}
        {initial.canEditOwn&&initial.actorStaffId===shift.staffId?<button type="button" className="min-h-11 text-left underline" disabled={busy} onClick={()=>{setForm(false);setRequestShift(shift);}}>Se faire remplacer / Échanger</button>:null}
      </div>
    );
  }
  return (
    <div className="grid gap-4">
      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {!schedule.enabled ? (
        <div className="rounded-xl border border-border p-5">
          <h2 className="font-semibold">Planning désactivé</h2>
          <p className="my-2 text-sm text-muted-foreground">
            La salle continue à fonctionner normalement sans planning.
          </p>
          {canConfigure ? (
            <button
              className={primary}
              disabled={busy}
              onClick={() => void act("settings", { enabled: true })}
            >
              Activer le planning
            </button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex flex-wrap items-center gap-2 text-sm">
              Site
              <select
                className={control}
                value={siteId}
                onChange={(e) => router.push(link(e.target.value, week))}
              >
                {sites.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <Link
              prefetch={false}
              className={control}
              href={link(siteId, addDay(week, -7))}
            >
              Semaine précédente
            </Link>
            <span className="text-sm font-medium">
              {label(week)} – {label(days[6]!)}
            </span>
            <Link
              prefetch={false}
              className={control}
              href={link(siteId, addDay(week, 7))}
            >
              Semaine suivante
            </Link>
          </div>
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <button
                className={primary}
                onClick={() => open(null)}
                disabled={busy || !schedule.staff.length}
              >
                Ajouter un horaire
              </button>
              <button
                className={control}
                disabled={busy}
                onClick={() => void act("copy", { siteId, week })}
              >
                Copier la semaine précédente
              </button>
              {canConfigure ? (
                <button
                  className={control}
                  disabled={busy}
                  onClick={() => void act("settings", { enabled: false })}
                >
                  Désactiver
                </button>
              ) : null}
            </div>
          ) : null}
          {busy ? <p role="status">Chargement…</p> : null}
          <div className="hidden overflow-x-auto rounded-lg border border-border sm:block">
            <table className="w-full table-fixed text-sm">
              <thead>
                <tr>
                  <th className="p-2 text-left">Équipe</th>
                  {days.map((d) => (
                    <th key={d} className="p-2 text-left">
                      {label(d)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {people.map((p) => (
                  <tr key={p.id} className="border-t border-border align-top">
                    <th className="p-2 text-left">
                      {staffLabel(p.name, p.id)}
                    </th>
                    {days.map((d) => (
                      <td key={d} className="space-y-2 p-1">
                        {schedule.shifts
                          .filter((s) => s.staffId === p.id && s.day === d)
                          .map(chip)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid gap-3 sm:hidden">
            <label className="grid gap-1 text-sm">
              Jour
              <select
                value={active}
                className={control}
                onChange={(e) => setActive(e.target.value)}
              >
                {days.map((d) => (
                  <option key={d} value={d}>
                    {label(d)}
                  </option>
                ))}
              </select>
            </label>
            {people.map((p) => (
              <section
                key={p.id}
                className="grid gap-2 rounded-lg border border-border p-3"
              >
                <h3 className="font-medium">{staffLabel(p.name, p.id)}</h3>
                {schedule.shifts
                  .filter((s) => s.staffId === p.id && s.day === active)
                  .map(chip)}
              </section>
            ))}
          </div>
          {!schedule.shifts.length ? (
            <p className="text-sm text-muted-foreground">
              Aucun horaire pour cette semaine.
            </p>
          ) : null}
          {requestShift?<RequestComposer key={`${requestShift.id}:${requestShift.day}`} organizationId={organizationId} siteId={siteId} week={week} source={requestShift} staff={schedule.staff} shifts={schedule.shifts} sites={sites} close={()=>setRequestShift(null)}/>:null}
          {form ? (
            <form
              ref={formRef}
              tabIndex={-1}
              className="grid max-w-lg gap-3 rounded-lg border border-border p-4"
              onSubmit={(e) => {
                e.preventDefault();
                void act(
                  chosen ? "shifts/change" : "shifts",
                  chosen
                    ? {
                        siteId,
                        seriesId: chosen.seriesId,
                        day: chosen.day,
                        start,
                        end,
                        future,
                        remove,
                        ...(reason.trim()?{reason:reason.trim()}:{}),
                      }
                    : { siteId, staffId: staff, id, day, start, end, weekly },
                );
              }}
            >
              <h2 className="font-semibold">
                {chosen ? "Modifier l’horaire" : "Ajouter un horaire"}
              </h2>
              {!chosen ? (
                <>
                  <label className="grid gap-1 text-sm">
                    Personne
                    <select
                      className={control}
                      value={staff}
                      onChange={(e) => setStaff(e.target.value)}
                    >
                      {schedule.staff.map((p) => (
                        <option key={p.id} value={p.id}>
                          {staffLabel(p.name, p.id)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm">
                    Jour
                    <select
                      className={control}
                      value={day}
                      onChange={(e) => setDay(e.target.value)}
                    >
                      {days.map((d) => (
                        <option key={d} value={d}>
                          {label(d)}
                        </option>
                      ))}
                    </select>
                  </label>
                </>
              ) : null}
              {chosen?<label className="grid gap-1 text-sm">Motif facultatif<input className={control} value={reason} maxLength={500} onChange={e=>setReason(e.target.value)}/></label>:null}
              {chosen ? (
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={remove}
                    onChange={(e) => setRemove(e.target.checked)}
                  />
                  Retirer l’horaire
                </label>
              ) : null}
              {!remove ? (
                <div className="flex flex-wrap gap-2">
                  <label className="grid gap-1 text-sm">
                    Début
                    <input
                      className={control}
                      type="time"
                      required
                      value={start}
                      onChange={(e) => setStart(e.target.value)}
                    />
                  </label>
                  <label className="grid gap-1 text-sm">
                    Fin
                    <input
                      className={control}
                      type="time"
                      required
                      value={end}
                      onChange={(e) => setEnd(e.target.value)}
                    />
                  </label>
                </div>
              ) : null}
              {!chosen ? (
                <label className="flex gap-2">
                  <input
                    type="checkbox"
                    checked={weekly}
                    onChange={(e) => setWeekly(e.target.checked)}
                  />
                  Chaque semaine
                </label>
              ) : chosen.weekly ? (
                <label className="grid gap-1 text-sm">
                  Appliquer à
                  <select
                    className={control}
                    value={future ? "future" : "day"}
                    onChange={(e) => setFuture(e.target.value === "future")}
                  >
                    <option value="day">Seulement ce jour</option>
                    <option value="future">Ce jour et les suivants</option>
                  </select>
                  {future && !remove ? (
                    <small>
                      Les jours modifiés individuellement gardent leurs horaires
                      :{" "}
                      {(initial.exceptions ?? [])
                        .filter(
                          (e) =>
                            e.seriesId === chosen.seriesId &&
                            e.day > chosen.day,
                        )
                        .map((e) => label(e.day))
                        .join(", ") || "aucun jour modifié à venir"}
                      .
                    </small>
                  ) : null}
                </label>
              ) : null}
              <div className="flex gap-2">
                <button
                  type="submit"
                  className={primary}
                  disabled={busy || (!remove && start === end)}
                >
                  {remove ? "Confirmer le retrait" : "Enregistrer"}
                </button>
                <button
                  className={control}
                  type="button"
                  onClick={() => setForm(false)}
                >
                  Annuler
                </button>
              </div>
            </form>
          ) : null}
        </>
      )}
    </div>
  );
}
