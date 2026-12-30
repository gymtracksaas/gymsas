import { csvLine } from '../customer-domain/contracts/csv-cell.js';
import type { DeadlineFilters } from './deadline-views.js';
import type { DeadlineRow } from './membership-deadlines.service.js';

const statusLabels: Record<DeadlineRow['paymentState'], string> = {
  paid: 'Pay\u00e9',
  unpaid: '\u00c0 payer',
  overdue: 'En retard',
  exempt: 'Exon\u00e9r\u00e9',
  review: '\u00c0 v\u00e9rifier',
};

const deadlineCsvDateHeaders = {
  today: "Fin d'abonnement",
  upcoming: "Fin d'abonnement",
  expired: "Fin d'abonnement",
  overdue: 'Paiement d\u00fb le',
  unpaid: 'Paiement d\u00fb le',
  renewal: "Fin d'abonnement",
} as const satisfies Record<DeadlineFilters['view'], string>;

export type CsvRow = Pick<DeadlineRow, 'name' | 'memberCode' | 'site' | 'plan' | 'date' | 'paymentState' | 'imported'> &
  Partial<Pick<DeadlineRow, 'amountMinor' | 'daysPast'>>;

function dirhams(minor: string): string {
  const amount = BigInt(minor);
  return `${amount / 100n},${(amount % 100n).toString().padStart(2, '0')}`;
}

function paymentCells(row: CsvRow, view: DeadlineFilters['view']): string[] {
  if (view === 'unpaid') return [dirhams(row.amountMinor ?? '0'), String(Math.max(0, row.daysPast ?? 0))];
  return [row.imported && row.paymentState === 'review' ? 'Repris de votre ancien fichier' : statusLabels[row.paymentState]];
}

export function* deadlinesCsvChunks(rows: Iterable<CsvRow>, view: DeadlineFilters['view'], header = true) {
  const columns = ['Nom complet', 'Matricule', 'Site', 'Formule', deadlineCsvDateHeaders[view],
    ...(view === 'unpaid' ? ['Montant (MAD)', 'Jours de retard'] : ['R\u00e8glement'])];
  if (header) yield '\uFEFF' + csvLine(columns);
  let chunk = '';
  let bytes = 0;
  for (const row of rows) {
    const line = csvLine([
      row.name, row.memberCode, row.site, row.plan ?? '', row.date, ...paymentCells(row, view),
    ]);
    const size = Buffer.byteLength(line);
    if (chunk && bytes + size > 64 * 1024) {
      yield chunk;
      chunk = '';
      bytes = 0;
    }
    chunk += line;
    bytes += size;
  }
  if (chunk) yield chunk;
}
