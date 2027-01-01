import { csvLine } from '../customer-domain/contracts/csv-cell.js';
import { dirhams, monthLabel, previousLabel, type FileValue, type ReportFile } from './report-file-lines.js';

const columns = [
  'Mois', 'État du mois', 'Site', 'Rubrique', 'Ligne', 'Nombre', 'Montant (MAD)',
  'Période d’avant', 'Nombre avant', 'Montant avant (MAD)',
];

function cells(value: FileValue): [string, string] {
  if (!value) return ['Non disponible', 'Non disponible'];
  return [
    value.count === undefined ? '' : String(value.count),
    value.amountMinor === undefined ? '' : dirhams(value.amountMinor),
  ];
}

export function reportCsv(file: ReportFile): Buffer {
  const month = [monthLabel(file.month), file.finished ? 'Terminé' : 'En cours', file.siteName ?? 'Tous les sites'];
  const before = previousLabel(file.previous);
  const lines = file.sections.flatMap(({ title, lines: rows }) => rows.map((row) =>
    csvLine([...month, title, row.label, ...cells(row.value), before, ...cells(row.before)])));
  return Buffer.from('\uFEFF' + csvLine(columns) + lines.join(''));
}
