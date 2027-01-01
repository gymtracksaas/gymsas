import type { monthlyReport } from './monthly-report.js';

export type ReportNumbers = ReturnType<typeof monthlyReport>['total'];
export type FileValue = { count?: number; amountMinor?: string } | null;
export type FileLine = { label: string; value: FileValue; before: FileValue };
export type FileSection = { title: string; lines: FileLine[]; empty?: string };
export type ReportFile = {
  gymName: string;
  month: string;
  finished: boolean;
  siteName: string | null;
  previous: { month: string; days: number | null };
  sections: FileSection[];
  createdAt: Date;
};

const reasonLabels = new Map([
  ['price', 'Prix'], ['moved', 'Déménagement'], ['no_time', 'Manque de temps'], ['other_gym', 'Autre salle'],
  ['personal', 'Personnel'], ['other', 'Autre'],
]);

type Item = { id: string; name: string; count: number; amountMinor: string };

const amount = (amountMinor: string): FileValue => ({ amountMinor });
const count = (value: number | null | undefined): FileValue => value === null || value === undefined ? null : { count: value };
const sum = (value: { count: number; amountMinor: string } | null): FileValue =>
  value && { count: value.count, amountMinor: value.amountMinor };

function itemLines(items: readonly Item[], before: readonly Item[] | null, prefix = ''): FileLine[] {
  const known = new Set(items.map(({ id }) => id));
  const onlyBefore = (before ?? []).filter(({ id }) => !known.has(id)).map((item) => ({ ...item, count: 0, amountMinor: '0' }));
  return [...items, ...onlyBefore].map((item) => ({
    label: prefix + item.name,
    value: sum(item),
    before: before && sum(before.find(({ id }) => id === item.id) ?? { count: 0, amountMinor: '0' }),
  }));
}

function reasonItems(numbers: ReportNumbers): Item[] | null {
  return numbers.departures && numbers.departures.reasons.map(({ reason, count: people }) => ({
    id: reason ?? '', name: reasonLabels.get(reason ?? '') ?? 'Motif non précisé', count: people, amountMinor: '0',
  }));
}

export function reportFileSections(report: ReportNumbers, before: ReportNumbers, hasInsurance: boolean): FileSection[] {
  const insurance = hasInsurance || [report, before].some((numbers) => numbers.insurance && numbers.insurance.count !== 0);
  const line = (label: string, read: (numbers: ReportNumbers) => FileValue): FileLine =>
    ({ label, value: read(report), before: read(before) });
  const departures = reasonItems(report);
  return [
    { title: 'Argent encaissé', lines: [
      line('Encaissé', ({ collected }) => amount(collected.amountMinor)),
      line('Paiements reçus', ({ collected }) => sum(collected.paid)),
      line('Paiements annulés', ({ collected }) => sum(collected.cancelled)),
      line('Abonnements, après les offres', ({ membershipsMinor }) => amount(membershipsMinor)),
      ...(insurance ? [line('Assurance', (numbers) => sum(numbers.insurance))] : []),
      line('Frais', ({ fees }) => fees && amount(fees.amountMinor)),
      ...(report.fees ? itemLines(report.fees.items, before.fees?.items ?? null, 'Frais : ') : []),
    ] },
    { title: 'Caisse et impayés', lines: [
      line('Impayés', ({ unpaid }) => sum(unpaid)),
      line('Impayés des membres archivés', ({ unpaidArchived }) => sum(unpaidArchived)),
      line('Argent rendu', ({ cashReturned }) => sum(cashReturned)),
      line('Reste à rendre', ({ cashToReturn }) => sum(cashToReturn)),
      line('Écarts de caisse', ({ cashDifferences }) => sum(cashDifferences)),
    ] },
    { title: 'Membres', lines: [
      line('Inscriptions', ({ registrations }) => count(registrations)),
      line('Renouvellements', ({ renewals }) => count(renewals)),
      line('Retours', ({ returns }) => count(returns)),
      line('Départs', (numbers) => count(numbers.departures?.count)),
      ...(departures ? itemLines(departures, reasonItems(before), 'Départs : ').map((item) => ({
        label: item.label, value: count(item.value?.count), before: count(item.before?.count),
      })) : []),
      line('Membres importés', ({ importedMembers }) => count(importedMembers)),
      line('Archivages automatiques', ({ automaticArchives }) => count(automaticArchives)),
    ] },
    { title: 'Formules', lines: itemLines(report.plans, before.plans), empty: 'Aucun abonnement vendu ou payé sur cette période.' },
    {
      title: 'Offres',
      lines: report.offers ? itemLines(report.offers, before.offers) : [{ label: 'Offres', value: null, before: before.offers && {} }],
      empty: 'Aucune offre utilisée sur cette période.',
    },
  ];
}

export function monthLabel(month: string): string {
  return new Intl.DateTimeFormat('fr-MA', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`));
}

export function previousLabel({ month, days }: ReportFile['previous']): string {
  const name = monthLabel(month);
  if (days === null) return name;
  return days === 1 ? `${name}, premier jour seulement` : `${name}, ${days} premiers jours seulement`;
}

export function dirhams(minor: string, thousands = ''): string {
  const value = BigInt(minor);
  const size = value < 0n ? -value : value;
  const whole = (size / 100n).toString().replace(/\B(?=(\d{3})+$)/g, thousands);
  return `${value < 0n ? '-' : ''}${whole},${(size % 100n).toString().padStart(2, '0')}`;
}
