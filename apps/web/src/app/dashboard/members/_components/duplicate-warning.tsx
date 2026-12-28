"use client";

import Link from "next/link";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

import { StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatSiteDate } from "@/lib/format";
import { memberDetailHref } from "../contracts";
import type { PossibleDuplicate } from "../possible-duplicates";

export function useDuplicateWarning(answer: { possibleDuplicates?: PossibleDuplicate[] }) {
  const [dismissed, setDismissed] = useState<object | null>(null);
  const [confirmedIds, setConfirmedIds] = useState<string[]>([]);
  const duplicates = dismissed === answer ? undefined : answer.possibleDuplicates;
  return {
    duplicates,
    confirmedIds,
    confirm() {
      const ids = duplicates?.map(({ id }) => id) ?? [];
      setConfirmedIds(ids);
      return ids;
    },
    forget() {
      setDismissed(answer);
      setConfirmedIds([]);
    },
  };
}

export function DuplicateWarningPanel({ duplicates, organizationId, pending, onCreate, onEdit, onOpenProfile, children }: {
  duplicates: PossibleDuplicate[];
  organizationId: string;
  pending: boolean;
  onCreate: (form: HTMLFormElement) => void;
  onEdit: () => void;
  onOpenProfile: (href: string) => void;
  children?: ReactNode;
}) {
  const titleId = useId();
  const hintId = useId();
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    title.current?.focus();
  }, [duplicates]);

  return (
    <section aria-labelledby={titleId} className="space-y-4 rounded-xl border border-warning-border bg-card p-4">
      <div>
        <h2 aria-describedby={hintId} className="text-base font-semibold break-words outline-none" id={titleId} ref={title} tabIndex={-1}>
          Ce membre existe peut-être déjà
        </h2>
        <p className="mt-1 text-sm text-muted-foreground" id={hintId}>
          Rien n’est encore enregistré. Comparez avant de continuer : une famille peut partager le même téléphone.
        </p>
      </div>
      <ul className="divide-y divide-border border-y border-border">
        {duplicates.map((match) => {
          const name = `${match.firstName} ${match.lastName}`;
          return (
            <li className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between" key={match.id}>
              <div className="min-w-0 space-y-1.5 text-sm">
                <p className="font-medium [overflow-wrap:anywhere]">{name} <span className="font-normal text-muted-foreground tabular-nums">{match.memberCode}</span></p>
                <p className="text-muted-foreground [overflow-wrap:anywhere]">{match.siteName}</p>
                <p className="flex flex-wrap gap-1.5">
                  {match.samePhone ? <StatusPill label="Même téléphone" tone="caution" /> : null}
                  {match.sameName ? <StatusPill label="Nom très proche" tone="caution" /> : null}
                  {match.archived ? <StatusPill label="Archivé" tone="neutral" /> : null}
                </p>
                {match.membershipEndDate === undefined ? null : (
                  <p className="tabular-nums">
                    {match.membershipEndDate === null ? "Aucun abonnement" : `Fin de l’abonnement : ${formatSiteDate(match.membershipEndDate)}`}
                  </p>
                )}
              </div>
              <Button asChild className="w-full sm:w-auto" size="operational" variant="outline">
                <Link
                  aria-label={`Ouvrir le profil : ${name}, ${match.memberCode}`}
                  href={memberDetailHref(match.id, organizationId)}
                  onNavigate={(event) => {
                    event.preventDefault();
                    onOpenProfile(memberDetailHref(match.id, organizationId));
                  }}
                  prefetch={false}
                >
                  Ouvrir le profil
                </Link>
              </Button>
            </li>
          );
        })}
      </ul>
      {children}
      <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
        <Button
          className="w-full sm:w-auto"
          disabled={pending}
          onClick={(event) => {
            const { form } = event.currentTarget;
            if (form?.reportValidity()) onCreate(form);
          }}
          size="operational"
          type="button"
        >
          {pending ? "Enregistrement…" : "Créer quand même"}
        </Button>
        <Button
          className="w-full sm:w-auto"
          disabled={pending}
          onClick={(event) => {
            const field = event.currentTarget.form?.elements.namedItem("firstName");
            if (field instanceof HTMLElement) field.focus();
            onEdit();
          }}
          size="operational"
          type="button"
          variant="outline"
        >
          Modifier les informations
        </Button>
      </div>
    </section>
  );
}
