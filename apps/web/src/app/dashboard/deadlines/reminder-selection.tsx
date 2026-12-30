"use client";

import dynamic from "next/dynamic";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { currentSessionRevision } from "@/lib/auth/session-revision";
import { useMessageScope } from "../_components/member-message/message-scope";
import { SESSION_ENDED_MESSAGE } from "../_components/member-message/message-state";
import { postForJson } from "../_components/member-message/post-for-json";
import { parseReminderQueueOutcome, REMINDER_QUEUE_PATH, type ReminderPerson, type ReminderQueueOutcome, type ReminderQueueRequest } from "../_components/member-message/reminder-reads";
import type { Deadline } from "./contracts";
import type { DeadlineFilters } from "./data";
import { deadlineRowKey, selectedPeople, selectRows, type SelectedRows } from "./reminder-rows";

const QueuePopup = dynamic(() => import("../_components/member-message/queue-popup"), {
  ssr: false,
  loading: () => <p className="fixed right-4 bottom-4 z-50 rounded-lg border border-border bg-card px-4 py-2 shadow-lg" role="status" lang="fr-MA">Chargement…</p>,
});

const Selection = createContext<{ selected: SelectedRows; toggle: (keys: string[], checked: boolean) => void } | null>(null);

const refusals = {
  session: SESSION_ENDED_MESSAGE,
  access: "Vous n’avez plus accès à cette liste.",
} as const;

async function readQueue(request: ReminderQueueRequest, signal: AbortSignal): Promise<ReminderQueueOutcome> {
  try {
    return parseReminderQueueOutcome(await postForJson(REMINDER_QUEUE_PATH, request, signal));
  } catch {
    return { result: "unavailable" };
  }
}

export function SelectDeadline({ label, rowKey }: { label: string; rowKey: string }) {
  const selection = useContext(Selection);
  return (
    <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm sm:min-w-6 sm:justify-center">
      <input
        aria-label={`Sélectionner ${label}`}
        checked={selection?.selected.has(rowKey) ?? false}
        className="size-5 shrink-0 accent-primary sm:size-4"
        onChange={(event) => selection?.toggle([rowKey], event.target.checked)}
        type="checkbox"
      />
      <span className="sm:hidden">Sélectionner</span>
    </label>
  );
}

export function ReminderSelection({ children, filters, offset, rows }: {
  children: ReactNode;
  filters: DeadlineFilters;
  offset: number;
  rows: Deadline[];
}) {
  const scope = useMessageScope();
  const [selected, setSelected] = useState<SelectedRows>(() => new Map());
  const [reading, setReading] = useState(false);
  const [notice, setNotice] = useState("");
  const [started, setStarted] = useState<{ people: ReminderPerson[]; partial: boolean } | null>(null);
  const startButton = useRef<HTMLButtonElement>(null);
  const activeRead = useRef<AbortController | null>(null);
  const close = useCallback(() => setStarted(null), []);

  useEffect(() => () => activeRead.current?.abort(), []);

  const value = useMemo(() => ({
    selected,
    toggle: (keys: string[], checked: boolean) => {
      setNotice("");
      setSelected((current) => selectRows(current, rows, offset, keys, checked));
    },
  }), [offset, rows, selected]);

  const people = selectedPeople(selected, rows, offset);
  const checkedRows = rows.filter((row) => selected.has(deadlineRowKey(row))).length;
  const wholePage = rows.length > 0 && checkedRows === rows.length;

  async function prepare() {
    if (reading || !scope) return;
    setNotice("");
    if (people.length) {
      setStarted({ people, partial: false });
      return;
    }
    const revision = currentSessionRevision();
    const controller = new AbortController();
    activeRead.current = controller;
    setReading(true);
    const { view, siteId = null, late = null, ends = null } = filters;
    const outcome = await readQueue({ organizationId: scope.organizationId, view, siteId, late, ends }, controller.signal);
    if (controller.signal.aborted) return;
    setReading(false);
    if (currentSessionRevision() !== revision) return;
    if (outcome.result === "denied") setNotice(refusals[outcome.reason]);
    else if (outcome.result === "unavailable") setNotice("Nous n’avons pas pu préparer les rappels. Réessayez.");
    else if (outcome.items.length) setStarted({ people: outcome.items, partial: outcome.hasMore });
    else setNotice("Aucun rappel à préparer.");
  }

  return (
    <Selection.Provider value={value}>
      {rows.length ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
            <input
              checked={wholePage}
              className="size-5 shrink-0 accent-primary sm:size-4"
              onChange={(event) => value.toggle(rows.map(deadlineRowKey), event.target.checked)}
              ref={(box) => { if (box) box.indeterminate = checkedRows > 0 && !wholePage; }}
              type="checkbox"
            />
            Sélectionner la page
          </label>
          <Button
            aria-disabled={reading || undefined}
            aria-haspopup="dialog"
            className="aria-disabled:opacity-50"
            disabled={!scope}
            onClick={prepare}
            ref={startButton}
            size="operational"
            type="button"
          >
            {people.length ? `Préparer les rappels (${people.length})` : "Préparer les rappels"}
          </Button>
          {people.length ? (
            <Button
              onClick={() => {
                setSelected(new Map());
                startButton.current?.focus();
              }}
              size="operational"
              type="button"
              variant="ghost"
            >
              Effacer la sélection
            </Button>
          ) : null}
          <p className="text-sm text-muted-foreground empty:sr-only" role="status">
            {reading ? "Préparation…" : notice || (people.length ? `${people.length} ${people.length === 1 ? "membre sélectionné" : "membres sélectionnés"}` : "")}
          </p>
        </div>
      ) : null}
      {children}
      {started && scope ? (
        <QueuePopup
          onClose={close}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            startButton.current?.focus({ preventScroll: true });
          }}
          partial={started.partial}
          people={started.people}
          scope={scope}
          view={filters.view}
        />
      ) : null}
    </Selection.Provider>
  );
}
