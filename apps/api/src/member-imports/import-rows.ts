import type { Request } from 'express';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { suggestColumnMapping, type ImportTargetField } from './column-matcher.js';
import {
  assertNameMapping,
  boundedRowValues,
  mergeCellErrors,
  parseDraftMapping,
  type ImportDraftRowError,
  type MemberImportRowState,
} from './draft-contracts.js';
import { readImportUpload } from './import-file.js';
import { readSpreadsheet } from './reader/spreadsheet-reader.js';
import { normalizeDraftRow } from './row-normalizer.js';

export type ImportFileRow = {
  row_number: number;
  full_name: string | null;
  phone: string | null;
  unreadable_phone: string | null;
  email: string | null;
  unreadable_email: string | null;
  plan_name: string | null;
  end_date: string | null;
  unreadable_end_date: string | null;
  state: MemberImportRowState;
  error_codes: ImportDraftRowError[];
};

export type ImportFileColumn = { header: string; field: ImportTargetField | null };

export function parseOptionalSheet(raw: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw !== 'string' || raw.length > 120) invalidRequest();
  return raw;
}

export async function readImportRows(
  request: Pick<Request, 'headers'> & AsyncIterable<unknown>,
  sheet: string | undefined,
  rawMapping?: unknown,
): Promise<{ rows: ImportFileRow[]; columns: ImportFileColumn[] }> {
  const upload = await readImportUpload(request);
  const parsed = readSpreadsheet(upload.bytes, { filename: upload.filename, sheet });
  const mapping = parseDraftMapping(rawMapping, parsed.headers.length) ?? suggestColumnMapping(parsed.headers);
  assertNameMapping(mapping);
  const rows = parsed.rows.map((row): ImportFileRow => {
    const { normalized, unreadable, errors, rowNumber } = normalizeDraftRow(row, mapping);
    const errorCodes = mergeCellErrors(errors, normalized);
    const bounded = boundedRowValues(normalized);
    return {
      row_number: rowNumber,
      full_name: bounded.fullName,
      phone: normalized.phone,
      unreadable_phone: unreadable.phone,
      email: normalized.email,
      unreadable_email: unreadable.email,
      plan_name: bounded.planName,
      end_date: normalized.endDate,
      unreadable_end_date: unreadable.endDate,
      state: errorCodes.length > 0 ? 'error' : 'ready',
      error_codes: errorCodes,
    };
  });
  return {
    rows,
    columns: parsed.headers.map((header, index) => ({ header: header.slice(0, 120), field: mapping[index] ?? null })),
  };
}
