import type { ReactNode } from "react";
import Link from "next/link";

import { Card } from "@/components/ui/card";
import { formatSignedMad } from "@/lib/format";
import { cn } from "@/lib/utils";
import { reasonLabels } from "../_components/member-answer/contracts";
import { SECTION_TITLE_CLASS } from "../_components/overview/overview-styles";
import {
  changePercent,
  REPORT_LIST_PATH,
  reportHref,
  reportNumber,
  type ReportItem,
  type ReportMoney,
  type ReportNumber,
  type ReportNumbers,
} from "./contracts";

type Value = { kind: "money"; value: string } | { kind: "count"; value: number } | null;
type Links = (number: ReportNumber, item?: string) => string;

const MISSING = "Non disponible";
const linkClass = "font-medium underline underline-offset-4 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none";
const sum = (value: ReportMoney | null): Value => value && { kind: "money", value: value.amountMinor };
const amount = (value: string): Value => ({ kind: "money", value });
const count = (value: number | null | undefined): Value => value === null || value === undefined ? null : { kind: "count", value };
const shown = (value: Value) => !value ? MISSING : value.kind === "money" ? formatSignedMad(value.value) : String(value.value);

function Comparison({ value, before }: { value: Value; before: Value }) {
  if (!value) return null;
  const change = before ? changePercent(value.value, before.value) : null;
  return (
    <span className="text-xs leading-5 text-muted-foreground tabular-nums">
      {change ? <><span className="font-medium text-foreground">{change}</span>{" · "}</> : null}
      {`avant : ${before ? shown(before) : "non disponible"}`}
    </span>
  );
}

export function ReportSections({ report, before, hasInsurance, organizationId, month, siteId }: {
  report: ReportNumbers;
  before: ReportNumbers;
  hasInsurance: boolean;
  organizationId: string;
  month: string;
  siteId: string | null;
}) {
  const href: Links = (number, item) => reportHref(REPORT_LIST_PATH, organizationId, { month, number, siteId, item });
  const insurance = hasInsurance || [report, before].some((values) => values.insurance && values.insurance.count !== 0);
  return (
    <>
      <section aria-labelledby="report-main" className="flex flex-col gap-3">
        <h2 id="report-main" className={SECTION_TITLE_CLASS}>L’essentiel</h2>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          <MainNumber number="collected" href={href} value={amount(report.collected.amountMinor)} before={amount(before.collected.amountMinor)}
            note={report.collected.cancelled.count ? `${formatSignedMad(report.collected.paid.amountMinor)} payés, ${formatSignedMad(report.collected.cancelled.amountMinor)} annulés` : undefined} />
          <MainNumber number="unpaid" href={href} value={sum(report.unpaid)} before={sum(before.unpaid)} note="À la fin de la période, sans les membres archivés" />
          <MainNumber number="registrations" href={href} value={count(report.registrations)} before={count(before.registrations)} />
          <MainNumber number="renewals" href={href} value={count(report.renewals)} before={count(before.renewals)} />
          <MainNumber number="departures" href={href} value={count(report.departures?.count)} before={count(before.departures?.count)} />
          <MainNumber number="returns" href={href} value={count(report.returns)} before={count(before.returns)} />
        </ul>
      </section>

      <ItemTable title="Formules" itemHead="Formule" countHead="Vendus" items={report.plans} before={before.plans}
        empty="Aucun abonnement vendu ou payé sur cette période."
        countHref={(id) => href("plans", id)} amountHref={(id) => href("memberships", id)} />
      <ItemTable title="Offres" itemHead="Offre" countHead="Utilisations" items={report.offers} before={before.offers}
        empty="Aucune offre utilisée sur cette période."
        countHref={(id) => href("offers", id)} amountHref={(id) => href("offers", id)} />

      <div className="grid gap-5 lg:grid-cols-2 lg:items-start">
        <NumberList title="Détail de l’argent encaissé" note="Ces montants font partie de l’encaissé. Ils ne s’ajoutent pas au total.">
          <NumberRow number="memberships" label="Abonnements, après les offres" href={href} value={amount(report.membershipsMinor)} before={amount(before.membershipsMinor)} />
          {insurance ? <NumberRow number="insurance" href={href} value={sum(report.insurance)} before={sum(before.insurance)} /> : null}
          <NumberRow number="fees" href={href} value={report.fees && amount(report.fees.amountMinor)} before={before.fees && amount(before.fees.amountMinor)} />
          {report.fees?.items.map((fee) => (
            <NumberRow key={fee.id} number="fees" item={fee.id} label={`Frais : ${fee.name}`} href={href} value={sum(fee)}
              before={before.fees && amount(before.fees.items.find(({ id }) => id === fee.id)?.amountMinor ?? "0")} />
          ))}
        </NumberList>
        <NumberList title="Caisse et impayés">
          <NumberRow number="cash-returned" href={href} value={sum(report.cashReturned)} before={sum(before.cashReturned)} />
          <NumberRow number="cash-to-return" href={href} value={sum(report.cashToReturn)} before={sum(before.cashToReturn)} />
          <NumberRow number="unpaid-archived" href={href} value={sum(report.unpaidArchived)} before={sum(before.unpaidArchived)} />
          <NumberRow number="cash-differences" href={href} value={sum(report.cashDifferences)} before={sum(before.cashDifferences)} />
        </NumberList>
        <NumberList title="Départs par motif">
          {report.departures === null ? <li className="py-2.5 text-muted-foreground">{MISSING}</li>
            : report.departures.reasons.length === 0 ? <li className="py-2.5 text-muted-foreground">Aucun départ confirmé sur cette période.</li>
              : report.departures.reasons.map(({ reason, count: people }) => (
                <NumberRow key={reason} number="departures" item={reason} label={reasonLabel(reason)} href={href} value={count(people)}
                  before={before.departures && count(before.departures.reasons.find((value) => value.reason === reason)?.count ?? 0)} />
              ))}
        </NumberList>
        <NumberList title="Autres mouvements des membres">
          <NumberRow number="imported-members" href={href} value={count(report.importedMembers)} before={count(before.importedMembers)} />
          <NumberRow number="automatic-archives" href={href} value={count(report.automaticArchives)} before={count(before.automaticArchives)} />
        </NumberList>
      </div>
    </>
  );
}

export function reasonLabel(reason: string): string {
  return (reasonLabels as Record<string, string>)[reason] ?? "Motif non précisé";
}

function MainNumber({ number, href, value, before, note }: { number: ReportNumber; href: Links; value: Value; before: Value; note?: string }) {
  const { title } = reportNumber(number);
  return (
    <li className="min-w-0">
      <Card className="h-full gap-1 rounded-3xl p-5">
        <span className="text-sm font-medium">{title}</span>
        {value ? (
          <Link aria-label={`${title} : ${shown(value)}. Voir la liste`} className={cn(linkClass, "self-start pt-2 text-2xl leading-9 font-semibold tracking-[-0.03em] break-words tabular-nums")} href={href(number)} prefetch={false}>{shown(value)}</Link>
        ) : <span className="pt-2 text-lg leading-9 text-muted-foreground">{MISSING}</span>}
        <Comparison value={value} before={before} />
        {note ? <span className="text-xs leading-5 text-muted-foreground">{note}</span> : null}
      </Card>
    </li>
  );
}

function NumberList({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0">
      <Card className="gap-2 rounded-3xl p-5">
        <h2 className="text-base font-semibold">{title}</h2>
        {note ? <p className="text-muted-foreground">{note}</p> : null}
        <ul className="divide-y divide-border">{children}</ul>
      </Card>
    </section>
  );
}

function NumberRow({ number, item, label = reportNumber(number).title, href, value, before }: {
  number: ReportNumber; item?: string; label?: string; href: Links; value: Value; before: Value;
}) {
  return (
    <li className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 py-2.5">
      <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
      <span className="flex flex-col items-end text-right tabular-nums">
        {value ? <Link aria-label={`${label} : ${shown(value)}. Voir la liste`} className={cn(linkClass, "py-1")} href={href(number, item)} prefetch={false}>{shown(value)}</Link>
          : <span className="py-1 text-muted-foreground">{MISSING}</span>}
        <Comparison value={value} before={before} />
      </span>
    </li>
  );
}

function ItemTable({ title, itemHead, countHead, items, before, empty, countHref, amountHref }: {
  title: string; itemHead: string; countHead: string; items: ReportItem[] | null; before: ReportItem[] | null; empty: string;
  countHref: (id: string) => string; amountHref: (id: string) => string;
}) {
  const known = new Set(items?.map(({ id }) => id));
  const rows = items && [...items, ...(before ?? []).filter(({ id }) => !known.has(id)).map((item) => ({ ...item, count: 0, amountMinor: "0" }))];
  return (
    <section aria-label={title} className="min-w-0">
      <Card className="gap-3 rounded-3xl p-5">
        <h2 className="text-base font-semibold">{title}</h2>
        {!rows ? <p className="text-muted-foreground">{MISSING}</p> : rows.length === 0 ? <p className="text-muted-foreground">{empty}</p> : (
          <table className="w-full table-fixed text-left text-sm">
            <thead className="border-b border-border text-muted-foreground">
              <tr>
                <th scope="col" className="w-[36%] py-2 pr-3 font-medium">{itemHead}</th>
                <th scope="col" className="py-2 pr-3 text-right font-medium">{countHead}</th>
                <th scope="col" className="py-2 text-right font-medium">Argent</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {rows.map((row) => {
                const old = before?.find(({ id }) => id === row.id);
                return (
                  <tr key={row.id} className="align-top">
                    <th scope="row" className="py-2.5 pr-3 font-medium [overflow-wrap:anywhere]">{row.name}</th>
                    <ItemCell label={`${row.name}, ${countHead.toLowerCase()}`} href={countHref(row.id)} value={count(row.count)} before={before && count(old?.count ?? 0)} className="pr-3" />
                    <ItemCell label={`${row.name}, argent`} href={amountHref(row.id)} value={amount(row.amountMinor)} before={before && amount(old?.amountMinor ?? "0")} />
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </Card>
    </section>
  );
}

function ItemCell({ label, href, value, before, className }: { label: string; href: string; value: Value; before: Value; className?: string }) {
  return (
    <td className={cn("py-2.5 text-right tabular-nums", className)}>
      <span className="flex flex-col items-end">
        <Link aria-label={`${label} : ${shown(value)}. Voir la liste`} className={linkClass} href={href} prefetch={false}>{shown(value)}</Link>
        <Comparison value={value} before={before} />
      </span>
    </td>
  );
}
