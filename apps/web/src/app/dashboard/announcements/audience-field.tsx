"use client";

import { useEffect, useRef, useState } from "react";
import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { loadStaffRoleOptions } from "../staff/role-options";
import { searchPeople } from "./audience-actions";
import { audienceNames, maximumTargets, peoplePageSize, targetLabel, type AudienceKind, type AudienceTarget } from "./contracts";

type ChosenKind = Exclude<AudienceKind, "everyone">;
export type ChosenTargets = Record<ChosenKind, AudienceTarget[]>;
type Scope = { organizationId: string; revision: string | null };

const kinds: AudienceKind[] = ["everyone", "sites", "roles", "people"];
const selectOne: Record<ChosenKind, string> = {
  sites: "Sélectionnez au moins un site.", roles: "Sélectionnez au moins un rôle.", people: "Sélectionnez au moins une personne.",
};
const boxClass = "max-h-48 space-y-2 overflow-auto rounded-lg border p-3";
const rowClass = "flex items-start gap-2 wrap-anywhere";

function TargetOptions({ kind, name, options, chosen, onChange }: {
  kind: ChosenKind; name?: string; options: AudienceTarget[]; chosen: AudienceTarget[]; onChange: (next: AudienceTarget[]) => void;
}) {
  return options.map(option => (
    <label key={option.id} className={rowClass}>
      <input type="checkbox" name={name} value={option.id} className="mt-1 shrink-0" checked={chosen.some(({ id }) => id === option.id)}
        onChange={event => onChange(event.target.checked ? [...chosen, option] : chosen.filter(({ id }) => id !== option.id))} />
      <span className="min-w-0">{targetLabel(kind, option)}</span>
    </label>
  ));
}

function PeopleOptions({ organizationId, revision, chosen, onChange }: Scope & {
  chosen: AudienceTarget[]; onChange: (next: AudienceTarget[]) => void;
}) {
  const [search, setSearch] = useState({ query: "", offset: 0 });
  const [loaded, setLoaded] = useState<{ search: typeof search; items: AudienceTarget[]; hasMore: boolean; failed: boolean } | null>(null);
  const ready = loaded?.search === search ? loaded : null;
  const area = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let current = true;
    const timer = setTimeout(async () => {
      const page = await searchPeople(organizationId, revision, search.query, search.offset).catch(() => null);
      if (!current) return;
      setLoaded(previous => {
        const known = search.offset ? previous?.items ?? [] : [];
        if (!page) return { search, items: known, hasMore: false, failed: true };
        const added = page.items.filter(({ id }) => !known.some(person => person.id === id));
        return { search, items: [...known, ...added], hasMore: page.hasMore, failed: false };
      });
    }, search.query ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [organizationId, revision, search]);
  return (
    <div ref={area} role="group" aria-label="Choix des personnes" tabIndex={-1} className="space-y-3 outline-none">
      {chosen.length ? (
        <ul aria-label="Personnes sélectionnées" className="flex flex-wrap gap-2">
          {chosen.map(person => (
            <li key={person.id} className="flex max-w-full items-center gap-1 rounded-lg border bg-muted pl-3">
              <span className="min-w-0 wrap-anywhere">{targetLabel("people", person)}</span>
              <Button type="button" variant="ghost" size="icon-operational" className="shrink-0"
                aria-label={"Retirer " + targetLabel("people", person)}
                onClick={() => { onChange(chosen.filter(({ id }) => id !== person.id)); area.current?.focus(); }}><X aria-hidden="true" /></Button>
            </li>
          ))}
        </ul>
      ) : null}
      <label className="grid gap-2 font-medium">Rechercher une personne par son nom
        <Input type="search" maxLength={100} value={search.query} autoComplete="off"
          onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}
          onChange={event => setSearch({ query: event.target.value, offset: 0 })} />
      </label>
      <div className={boxClass} role="group" aria-label="Personnes" aria-busy={!ready}>
        <TargetOptions kind="people" options={loaded?.items ?? []} chosen={chosen} onChange={onChange} />
        <p role="status" className="text-muted-foreground empty:hidden">
          {!ready ? "Chargement des personnes…" : ready.failed ? "Liste des personnes indisponible."
            : ready.items.length ? "" : search.query.trim() ? "Aucune personne active ne correspond." : "Aucune personne active dans l’équipe."}
        </p>
        {ready?.failed || ready?.hasMore ? (
          <Button type="button" variant="outline" size="compact"
            onClick={() => { setSearch({ ...search, offset: ready.failed ? search.offset : search.offset + peoplePageSize }); area.current?.focus(); }}>
            {ready.failed ? "Réessayer" : "Afficher plus de personnes"}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

export function AudienceField({ organizationId, organizationName, revision, sites, kind, chosen, onKindChange, onChosenChange }: Scope & {
  organizationName: string;
  sites: { id: string; name: string }[];
  kind: AudienceKind;
  chosen: ChosenTargets;
  onKindChange: (kind: AudienceKind) => void;
  onChosenChange: (kind: ChosenKind, next: AudienceTarget[]) => void;
}) {
  const [roles, setRoles] = useState<{ items: AudienceTarget[]; hasMore: boolean } | "loading" | "failed" | null>(null);
  async function loadRoles() {
    setRoles("loading");
    const result = await loadStaffRoleOptions(organizationId, revision).catch(() => null);
    setRoles(result?.kind === "ready"
      ? { items: result.page.items.map(({ id, name }) => ({ id, name, email: null })), hasMore: result.page.hasMore }
      : "failed");
  }
  return (
    <fieldset className="min-w-0 space-y-2 text-sm">
      <legend className="font-medium">Destinataires · {organizationName}</legend>
      {kinds.map(value => (
        <label key={value} className="flex min-h-8 items-center gap-2">
          <input type="radio" name="scope" value={value} checked={kind === value} onChange={() => {
            onKindChange(value);
            if (value === "roles" && (roles === null || roles === "failed")) void loadRoles();
          }} />
          {audienceNames[value]}
        </label>
      ))}
      {kind === "sites" ? (
        <div className={boxClass} role="group" aria-label="Sites">
          <TargetOptions kind="sites" name="siteIds" options={sites.map(site => ({ ...site, email: null }))} chosen={chosen.sites}
            onChange={next => onChosenChange("sites", next)} />
        </div>
      ) : null}
      {kind === "roles" ? (
        <>
          <div className={boxClass} role="group" aria-label="Rôles" aria-busy={roles === "loading"}>
            {roles && typeof roles === "object" ? (
              <>
                <TargetOptions kind="roles" name="roleIds" options={roles.items} chosen={chosen.roles}
                  onChange={next => onChosenChange("roles", next)} />
                {roles.items.length ? null : <p className="text-muted-foreground">Aucun rôle n’existe encore dans votre organisation.</p>}
                {roles.hasMore ? <p className="text-muted-foreground">Seuls les 100 premiers rôles sont affichés.</p> : null}
              </>
            ) : (
              <p role="status" className="text-muted-foreground">
                {roles === "failed" ? "Liste des rôles indisponible." : "Chargement des rôles…"}
              </p>
            )}
            {roles === "failed" ? <Button type="button" variant="outline" size="compact" onClick={loadRoles}>Réessayer</Button> : null}
          </div>
          <p className="text-muted-foreground">Les anciens comptes « Manager » n’ont pas de rôle : choisissez Personnes pour les prévenir.</p>
        </>
      ) : null}
      {kind === "people" ? (
        <PeopleOptions organizationId={organizationId} revision={revision} chosen={chosen.people}
          onChange={next => onChosenChange("people", next)} />
      ) : null}
      {kind !== "everyone" && !chosen[kind].length ? <p className="text-muted-foreground">{selectOne[kind]}</p> : null}
      {kind !== "everyone" && chosen[kind].length > maximumTargets ? (
        <p role="alert">
          Une annonce peut viser au maximum 100 éléments choisis. {kind === "people" ? "Pour plus de personnes, choisissez des rôles, des sites ou toute l’équipe." : "Retirez-en quelques-uns."}
        </p>
      ) : null}
    </fieldset>
  );
}

export function RecipientCount({ kind, count, onRetry }: { kind: AudienceKind; count: number | null | undefined; onRetry: () => void }) {
  if (count === null) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <p role="status">Nombre de destinataires indisponible.</p>
        <Button type="button" variant="outline" size="compact" onClick={onRetry}>Réessayer</Button>
      </div>
    );
  }
  return (
    <p role="status" className={count === 0 ? "rounded-lg border border-warning-border bg-warning px-3 py-2 text-sm text-warning-foreground" : "text-sm font-medium"}>
      {count === undefined ? "Calcul du nombre de destinataires…"
        : count === 0 ? kind === "people" ? "Les personnes choisies n’ont plus accès à votre organisation. Choisissez au moins une personne active."
          : "Attention : personne d’autre que vous ne recevra cette annonce pour le moment. Vous pouvez la publier pour les personnes qui arriveront plus tard."
          : count === 1 ? "1 personne recevra cette annonce, en plus de vous."
            : `${count} personnes recevront cette annonce, en plus de vous.`}
    </p>
  );
}

export function AudienceSummary({ kind, targets }: { kind: AudienceKind; targets: AudienceTarget[] }) {
  if (kind === "everyone") return <span>{audienceNames.everyone}</span>;
  const labels = targets.length ? targets.map(target => targetLabel(kind, target)) : [targetLabel(kind, { name: null, email: null })];
  if (labels.length <= 10) return <span className="wrap-anywhere">{audienceNames[kind]} : {labels.join(", ")}</span>;
  return (
    <details>
      <summary className="cursor-pointer">{audienceNames[kind]} : {labels.length} sélections</summary>
      <span className="wrap-anywhere">{labels.join(", ")}</span>
    </details>
  );
}
