import { csvLine } from '../customer-domain/contracts/csv-cell.js';
import type { MemberImportRefusalReason } from './draft-contracts.js';

export type RefusedImportRow = {
  rowNumber: number;
  fullName: string | null;
  phone: string | null;
  unreadablePhone: string | null;
  email: string | null;
  unreadableEmail: string | null;
  planName: string | null;
  endDate: string | null;
  unreadableEndDate: string | null;
  refusalReason: MemberImportRefusalReason;
};

const REFUSAL_LABELS: Record<MemberImportRefusalReason, string> = {
  DUPLICATE_MEMBER: 'Membre déjà existant (même téléphone ou nom proche)',
  DUPLICATE_ROW: 'Doublon dans le fichier',
  INVALID_ROW: 'Ligne invalide',
};

export function* refusedRowsCsvChunks(rows: Iterable<RefusedImportRow>): Generator<string> {
  const header = ['Ligne', 'Nom complet', 'Téléphone', 'Email', 'Formule', 'Date de fin', 'Motif'];
  yield '\uFEFF' + csvLine(header);
  let chunk = '';
  let bytes = 0;
  for (const row of rows) {
    const line = csvLine([
      String(row.rowNumber),
      row.fullName ?? '',
      row.phone ?? row.unreadablePhone ?? '',
      row.email ?? row.unreadableEmail ?? '',
      row.planName ?? '',
      row.endDate ?? row.unreadableEndDate ?? '',
      REFUSAL_LABELS[row.refusalReason],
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
