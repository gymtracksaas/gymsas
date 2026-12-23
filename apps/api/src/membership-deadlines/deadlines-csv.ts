import type { DeadlineFilters, DeadlineRow } from './membership-deadlines.service.js';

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
} as const satisfies Record<DeadlineFilters['view'], string>;

function cell(value: string) {
  const safe = /^[\s\p{Cf}]*[=+\-@\t\r\n\uff1d\uff0b\uff0d\uff20]/u.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export type CsvRow = Pick<DeadlineRow, 'name' | 'memberNumber' | 'site' | 'plan' | 'date' | 'paymentState'>;

export function* deadlinesCsvChunks(rows: Iterable<CsvRow>, view: DeadlineFilters['view'], header = true) {
  const columns = ['Nom complet', 'Matricule', 'Site', 'Formule', deadlineCsvDateHeaders[view], 'R\u00e8glement'];
  if (header) yield '\uFEFF' + columns.map(cell).join(';') + '\r\n';
  let chunk = '';
  let bytes = 0;
  for (const row of rows) {
    const line = [
      row.name, row.memberNumber, row.site, row.plan ?? '', row.date, statusLabels[row.paymentState],
    ].map(cell).join(';') + '\r\n';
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
