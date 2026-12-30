"use client";

import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { createContext, useContext, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import {
  COVERAGE_SELECTION_LIMIT_MESSAGE,
  coverageFilterSearchTooShort,
  coverageSelectionLabel,
  coverageSelectionRequest,
  emptyCoverageSelection,
  sameCoverageFilter,
  selectCoverageFilter,
  toggleCoverageMember,
  type CoverageBatchFilter,
  type CoverageSelection,
  type CoverageSelectionRequest,
} from "../coverage-batch";

const CoverageBatchDialog = dynamic(() => import("./coverage-batch-dialog"), {
  ssr: false,
  loading: () => <p className="fixed right-4 bottom-4 z-50 rounded-lg border border-border bg-card px-4 py-2 shadow-lg" role="status" lang="fr-MA">Chargement…</p>,
});

export function CoverageSelectionProvider({
  organizationId,
  offerSelection,
  filter,
  children,
}: {
  organizationId: string;
  offerSelection: boolean;
  filter: CoverageBatchFilter;
  children: ReactNode;
}) {
  const router = useRouter();
  const [mode, setMode] = useState(false);
  const [selection, setSelection] = useState<CoverageSelection>(() => emptyCoverageSelection());
  const [limitNotice, setLimitNotice] = useState("");
  const [notice, setNotice] = useState("");
  const [dialogRequest, setDialogRequest] = useState<CoverageSelectionRequest | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const activeSelection = selection.kind === "filter" && !sameCoverageFilter(selection.filter, filter)
    ? emptyCoverageSelection()
    : selection;

  function toggleMode() {
    setMode((current) => !current);
    setLimitNotice("");
  }

  function toggleMember(member: { id: string; fullName: string }, checked: boolean) {
    setLimitNotice("");
    const next = toggleCoverageMember(activeSelection, member, checked);
    if (next.limitReached) {
      setLimitNotice(COVERAGE_SELECTION_LIMIT_MESSAGE);
      return;
    }
    setSelection(next.selection);
    setNotice("");
  }

  function selectAllInFilter() {
    if (coverageFilterSearchTooShort(filter)) return;
    setSelection(selectCoverageFilter(filter));
    setLimitNotice("");
    setNotice("");
  }

  function clearSelection() {
    setSelection(emptyCoverageSelection());
    setLimitNotice("");
    setNotice("");
  }

  function openDialog(trigger: HTMLElement | null) {
    if (activeSelection.kind === "members" && activeSelection.members.size === 0) return;
    opener.current = trigger;
    setLimitNotice("");
    setNotice("");
    setDialogRequest(coverageSelectionRequest(activeSelection));
  }

  function closeDialog(summary: string | null, refresh: boolean) {
    setDialogRequest(null);
    if (summary) {
      setSelection(emptyCoverageSelection());
      setLimitNotice("");
      setNotice(summary);
    }
    if (refresh) router.refresh();
  }

  return (
    <CoverageSelectionContext.Provider
      value={{
        offerSelection,
        filter,
        mode,
        selection: activeSelection,
        limitNotice,
        notice,
        toggleMode,
        toggleMember,
        selectAllInFilter,
        clearSelection,
        openDialog,
      }}
    >
      {children}
      {dialogRequest ? (
        <CoverageBatchDialog
          organizationId={organizationId}
          onClose={closeDialog}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            opener.current?.focus({ preventScroll: true });
          }}
          selection={dialogRequest}
        />
      ) : null}
    </CoverageSelectionContext.Provider>
  );
}

interface CoverageSelectionContextValue {
  offerSelection: boolean;
  filter: CoverageBatchFilter;
  mode: boolean;
  selection: CoverageSelection;
  limitNotice: string;
  notice: string;
  toggleMode: () => void;
  toggleMember: (member: { id: string; fullName: string }, checked: boolean) => void;
  selectAllInFilter: () => void;
  clearSelection: () => void;
  openDialog: (trigger: HTMLElement | null) => void;
}

const CoverageSelectionContext = createContext<CoverageSelectionContextValue | null>(null);

export function CoverageSelectionButton() {
  const context = useContext(CoverageSelectionContext);
  if (!context || !context.offerSelection) return null;
  return (
    <Button
      aria-pressed={context.mode}
      onClick={context.toggleMode}
      size="operational"
      type="button"
      variant={context.mode ? "default" : "outline"}
    >
      Donner une formule
    </Button>
  );
}

export function CoverageSelectMember({ memberId, name }: { memberId: string; name: string }) {
  const context = useContext(CoverageSelectionContext);
  if (!context || !context.offerSelection || !context.mode) return null;
  const { selection } = context;
  const filterSelected = selection.kind === "filter";
  const checked = selection.kind === "filter" || selection.members.has(memberId);
  return (
    <label className="relative z-10 flex min-h-11 min-w-11 shrink-0 cursor-pointer items-center justify-center">
      <input
        aria-label={`Sélectionner ${name}`}
        checked={checked}
        className="size-5 shrink-0 accent-primary focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
        disabled={filterSelected}
        onChange={(event) => context.toggleMember({ id: memberId, fullName: name }, event.target.checked)}
        type="checkbox"
      />
    </label>
  );
}

export function CoverageSelectionBar() {
  const context = useContext(CoverageSelectionContext);
  if (!context || !context.offerSelection || !context.mode) return null;
  const empty = context.selection.kind === "members" && context.selection.members.size === 0;
  const searchTooShort = coverageFilterSearchTooShort(context.filter);
  return (
    <div className="sticky bottom-20 z-20 mt-4 rounded-2xl border border-border bg-card p-3 shadow-lg lg:bottom-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium text-foreground" role="status" aria-live="polite">{coverageSelectionLabel(context.selection)}</p>
          {context.limitNotice ? <p className="text-sm text-danger-foreground" role="alert">{context.limitNotice}</p> : null}
          {context.notice ? <p className="text-sm text-muted-foreground" role="status" aria-live="polite">{context.notice}</p> : null}
          {searchTooShort ? <p className="text-sm text-muted-foreground">Écrivez au moins 2 caractères pour tout sélectionner.</p> : null}
        </div>
        <div className="flex flex-wrap gap-2 max-sm:*:grow max-sm:*:justify-center">
          <Button disabled={searchTooShort} onClick={context.selectAllInFilter} size="operational" type="button" variant="outline">
            Tout sélectionner dans ce filtre
          </Button>
          <Button disabled={empty} onClick={context.clearSelection} size="operational" type="button" variant="ghost">
            Effacer
          </Button>
          <Button
            aria-disabled={empty || undefined}
            aria-haspopup="dialog"
            className="aria-disabled:opacity-50"
            onClick={(event) => context.openDialog(event.currentTarget)}
            size="operational"
            type="button"
          >
            Continuer
          </Button>
        </div>
      </div>
    </div>
  );
}
