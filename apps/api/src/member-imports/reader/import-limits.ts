import { CustomerDomainError } from '../../customer-domain/errors/customer-domain.error.js';

export const MAX_IMPORT_FILE_BYTES = 5_242_880;
export const MAX_IMPORT_UNPACKED_BYTES = 20_971_520;
export const MAX_IMPORT_ROWS = 2_000;
export const MAX_IMPORT_COLUMNS = 50;
const MAX_IMPORT_CELL_LENGTH = 1_000;
export const MAX_IMPORT_READ_MS = 3_000;
export const MAX_ZIP_ENTRIES = 200;
export const MAX_PREVIEW_ROWS = 20;

export type ImportFileType = 'csv' | 'xlsx' | 'xls';

export type ImportCell = {
  value: string;
  isExcelDate?: boolean;
  hadFormula?: boolean;
};

export type RawSheetGrid = {
  sheetNames: string[];
  selectedSheet: string;
  rows: ImportCell[][];
};

export function assertWithinDeadline(deadlineMs: number): void {
  if (performance.now() > deadlineMs) {
    throw new CustomerDomainError('IMPORT_FILE_TIMEOUT');
  }
}

export function clampCellText(text: string): string {
  const cleaned = text.replaceAll('\0', '').trim();
  return cleaned.length > MAX_IMPORT_CELL_LENGTH
    ? cleaned.slice(0, MAX_IMPORT_CELL_LENGTH)
    : cleaned;
}

export function isFormulaPrefix(text: string): boolean {
  return /^[\s\p{Cf}]*[=\uff1d]/u.test(text);
}
