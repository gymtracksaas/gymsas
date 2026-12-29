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

const FORMULA_GUARD_PATTERN = /^[\s\p{Cf}]*[=+\-@\t\r\n\uff1d\uff0b\uff0d\uff20]/u;

export function needsFormulaGuard(value: string): boolean {
  return FORMULA_GUARD_PATTERN.test(value);
}

function cell(value: string): string {
  const safe = needsFormulaGuard(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function* refusedRowsCsvChunks(rows: Iterable<RefusedImportRow>): Generator<string> {
  const header = ['Ligne', 'Nom complet', 'Téléphone', 'Email', 'Formule', 'Date de fin', 'Motif'];
  yield '\uFEFF' + header.map(cell).join(';') + '\r\n';
  let chunk = '';
  let bytes = 0;
  for (const row of rows) {
    const line = [
      String(row.rowNumber),
      row.fullName ?? '',
      row.phone ?? row.unreadablePhone ?? '',
      row.email ?? row.unreadableEmail ?? '',
      row.planName ?? '',
      row.endDate ?? row.unreadableEndDate ?? '',
      REFUSAL_LABELS[row.refusalReason],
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
