"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { loadReaders } from "./audience-actions";
import { readersPageSize, type AnnouncementReader, type AnnouncementReadings } from "./contracts";

interface ReaderList { items: AnnouncementReader[]; next: number; hasMore: boolean; state: "loading" | "failed" | "ready" }

function ReaderGroup({ label, readers }: { label: string; readers: AnnouncementReader[] }) {
  if (!readers.length) return null;
  return (
    <section aria-label={label}>
      <h4 className="text-xs font-semibold text-muted-foreground">{label}</h4>
      <ul className="divide-y divide-border">
        {readers.map(reader => (
          <li key={reader.id} className="flex flex-wrap items-baseline justify-between gap-x-3 py-2">
            <span className="min-w-0 wrap-anywhere">{reader.name}</span>
            {reader.readLabel ? <span className="text-muted-foreground">{reader.readLabel}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Readings({ organizationId, revision, announcementId, title, readings }: {
  organizationId: string; revision: string | null; announcementId: string; title: string; readings: AnnouncementReadings | null;
}) {
  const [open, setOpen] = useState(false);
  const [list, setList] = useState<ReaderList | null>(null);
  const areaId = useId();

  if (!readings) return <p className="text-sm text-muted-foreground">Lectures non suivies</p>;
  if (!readings.recipients) return <p className="text-sm text-muted-foreground">Aucun destinataire</p>;

  async function load(known: AnnouncementReader[], offset: number) {
    setList({ items: known, next: offset, hasMore: false, state: "loading" });
    const page = await loadReaders(organizationId, revision, announcementId, offset).catch(() => null);
    if (!page) return setList({ items: known, next: offset, hasMore: false, state: "failed" });
    const added = page.items.filter(({ id }) => !known.some(reader => reader.id === id));
    setList({ items: [...known, ...added], next: offset + readersPageSize, hasMore: page.hasMore, state: "ready" });
  }

  function toggle() {
    setOpen(!open);
    if (!open && list?.state !== "loading") void load([], 0);
  }

  const loadingMore = list?.state === "loading" && list.items.length > 0;
  const allShown = list?.state === "ready" && list.next > readersPageSize && !list.hasMore;

  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{readings.read} / {readings.recipients} lues</span>
        <Button type="button" variant="outline" aria-expanded={open} aria-controls={open ? areaId : undefined}
          aria-label={(open ? "Masquer les lectures : " : "Voir les lectures : ") + title} onClick={toggle}>
          {open ? "Masquer les lectures" : "Voir les lectures"}
        </Button>
      </div>
      {open ? (
        <div id={areaId} role="group" aria-label={"Lectures : " + title} aria-busy={list?.state === "loading"}
          className="space-y-3 rounded-lg border p-3">
          <ReaderGroup label="Non lue" readers={list?.items.filter(({ readLabel }) => !readLabel) ?? []} />
          <ReaderGroup label="Lue" readers={list?.items.filter(({ readLabel }) => readLabel) ?? []} />
          <p role="status" className="text-muted-foreground empty:hidden">
            {list?.state === "loading" ? "Chargement des lectures…" : list?.state === "failed" ? "Liste des lectures indisponible."
              : list?.items.length ? "" : "Aucun destinataire"}
          </p>
          {list?.state === "failed" || list?.hasMore || loadingMore || allShown ? (
            <Button type="button" variant="outline" size="compact" aria-disabled={loadingMore || allShown}
              onClick={() => { if (!loadingMore && !allShown) void load(list.items, list.next); }}>
              {loadingMore ? "Chargement…" : list.state === "failed" ? "Réessayer" : allShown ? "Toutes les personnes affichées" : "Afficher plus de personnes"}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
