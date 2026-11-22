import type { DeadlineRow } from './membership-deadlines.service.js';

const statusLabels: Record<DeadlineRow['paymentState'], string> = {
  paid: 'Pay\u00e9',
  unpaid: '\u00c0 payer',
  overdue: 'En retard',
  exempt: 'Exon\u00e9r\u00e9',
  review: '\u00c0 v\u00e9rifier',
};

function cell(value: string) {
  const safe = /^[\s\p{Cf}]*[=+\-@\t\r\n\uff1d\uff0b\uff0d\uff20]/u.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function deadlinesCsv(rows: DeadlineRow[]) {
  const columns = ['Nom complet', 'Matricule', 'Site', 'Formule', '\u00c9ch\u00e9ance', 'R\u00e8glement'];
  const result = [columns, ...rows.map(row => [
    row.name, row.memberNumber, row.site, row.plan, row.date, statusLabels[row.paymentState],
  ])];
  return '\uFEFF' + result.map(values => values.map(cell).join(';')).join('\r\n') + '\r\n';
}
