import { useId } from "react";
import { FieldLabel, operationalFieldClass } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/select";
import { MOVE_REASON_LIMIT } from "../member-move";

export function MoveMemberFields({ fromSiteName, sites, toSiteId, reason, disabled, onSite, onReason }: {
  fromSiteName: string;
  sites: Array<{ id: string; name: string }>;
  toSiteId: string;
  reason: string;
  disabled: boolean;
  onSite: (siteId: string) => void;
  onReason: (reason: string) => void;
}) {
  const id = useId();
  const newSite = sites.find((site) => site.id === toSiteId);
  return (
    <>
      <dl className="space-y-1 rounded-xl bg-muted px-4 py-3 text-sm">
        <div className="flex flex-wrap justify-between gap-x-4">
          <dt className="text-muted-foreground">Site actuel</dt>
          <dd className="font-medium wrap-anywhere">{fromSiteName}</dd>
        </div>
        {sites.length === 1 ? (
          <div className="flex flex-wrap justify-between gap-x-4">
            <dt className="text-muted-foreground">Nouveau site</dt>
            <dd className="font-medium wrap-anywhere">{sites[0].name}</dd>
          </div>
        ) : null}
      </dl>
      {sites.length > 1 ? (
        <div className="space-y-1.5">
          <FieldLabel htmlFor={`${id}-site`}>Nouveau site</FieldLabel>
          <NativeSelect disabled={disabled} id={`${id}-site`} onChange={(event) => onSite(event.target.value)} required value={toSiteId}>
            <option disabled value="">Choisir un site</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </NativeSelect>
        </div>
      ) : null}
      <section aria-labelledby={`${id}-changes`} className="space-y-2 text-sm">
        <h3 className="font-semibold" id={`${id}-changes`}>Ce qui change</h3>
        <ul className="list-disc space-y-1 pl-5 wrap-anywhere">
          <li>Le membre garde son code, ses abonnements, ses paiements et sa photo.</li>
          <li>{`Les paiements déjà reçus restent dans la caisse de ${fromSiteName}.`}</li>
          <li>{`Les prochains paiements et les montants impayés passent ${newSite ? `à ${newSite.name}` : "au nouveau site"}.`}</li>
        </ul>
        <p className="rounded-lg border border-warning-border bg-warning/50 px-4 py-3 text-warning-foreground wrap-anywhere">
          {`L’équipe de ${fromSiteName} ne verra plus ce profil, même si le membre s’y entraîne encore.`}
        </p>
      </section>
      <div className="space-y-1.5">
        <FieldLabel htmlFor={`${id}-reason`}>Motif (facultatif)</FieldLabel>
        <Input autoComplete="off" className={operationalFieldClass} disabled={disabled} id={`${id}-reason`} maxLength={MOVE_REASON_LIMIT} onChange={(event) => onReason(event.target.value)} value={reason} />
      </div>
    </>
  );
}
