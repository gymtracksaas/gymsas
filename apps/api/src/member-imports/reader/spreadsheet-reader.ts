import { CustomerDomainError } from '../../customer-domain/errors/customer-domain.error.js';
import { readCsvWorkbook } from './csv-reader.js';
import {
  MAX_IMPORT_FILE_BYTES,
  MAX_IMPORT_READ_MS,
  MAX_IMPORT_ROWS,
  type ImportCell,
  type ImportFileType,
  type RawSheetGrid,
} from './import-limits.js';
import { readXlsWorkbook } from './xls-reader.js';
import { readXlsxWorkbook } from './xlsx-reader.js';

export type ParsedDataRow = {
  rowNumber: number;
  cells: ImportCell[];
};

export type ParsedSpreadsheet = {
  fileType: ImportFileType;
  sheets: string[];
  selectedSheet: string;
  headers: string[];
  rows: ParsedDataRow[];
  totalRows: number;
  skippedEmptyRows: number;
  formulaCellCount: number;
};

const KNOWN_DISALLOWED_SIGNATURES: readonly Uint8Array[] = [
  Uint8Array.from([0x25, 0x50, 0x44, 0x46]),
  Uint8Array.from([0x89, 0x50, 0x4e, 0x47]),
  Uint8Array.from([0xff, 0xd8, 0xff]),
  Uint8Array.from([0x47, 0x49, 0x46, 0x38]),
  Uint8Array.from([0x52, 0x49, 0x46, 0x46]),
  Uint8Array.from([0x1f, 0x8b]),
  Uint8Array.from([0x37, 0x7a, 0xbc, 0xaf]),
  Uint8Array.from([0x52, 0x61, 0x72, 0x21]),
  Uint8Array.from([0x7f, 0x45, 0x4c, 0x46]),
  Uint8Array.from([0x4d, 0x5a]),
];

function startsWithSignature(bytes: Buffer, sig: Uint8Array): boolean {
  if (bytes.length < sig.length) return false;
  for (let i = 0; i < sig.length; i += 1) {
    if (bytes[i] !== sig[i]) return false;
  }
  return true;
}

function isZipSignature(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (
    (bytes[2] === 0x03 && bytes[3] === 0x04) ||
    (bytes[2] === 0x05 && bytes[3] === 0x06)
  );
}

function isOle2Signature(bytes: Buffer): boolean {
  return (
    bytes.length >= 8 &&
    bytes[0] === 0xd0 &&
    bytes[1] === 0xcf &&
    bytes[2] === 0x11 &&
    bytes[3] === 0xe0 &&
    bytes[4] === 0xa1 &&
    bytes[5] === 0xb1 &&
    bytes[6] === 0x1a &&
    bytes[7] === 0xe1
  );
}

function looksLikeBinaryNotUtf16(bytes: Buffer): boolean {
  if (
    bytes.length >= 2 &&
    ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff))
  ) {
    return false;
  }
  const sampleLen = Math.min(bytes.length, 4096);
  let controlBytes = 0;
  for (let i = 0; i < sampleLen; i += 1) {
    const b = bytes[i] ?? 0;
    if (b === 0) return true;
    if (b < 0x09 || (b > 0x0d && b < 0x20)) controlBytes += 1;
  }
  return controlBytes > sampleLen * 0.05;
}

function detectFileType(bytes: Buffer, filename?: string): ImportFileType {
  if (isZipSignature(bytes)) return 'xlsx';
  if (isOle2Signature(bytes)) return 'xls';
  for (const sig of KNOWN_DISALLOWED_SIGNATURES) {
    if (startsWithSignature(bytes, sig)) {
      throw new CustomerDomainError('IMPORT_FILE_UNSUPPORTED_TYPE');
    }
  }
  const ext = filename?.trim().toLowerCase().split('.').pop();
  if (ext && ext !== 'csv' && ext !== 'txt' && ext !== 'xlsx' && ext !== 'xls') {
    throw new CustomerDomainError('IMPORT_FILE_UNSUPPORTED_TYPE');
  }
  if (looksLikeBinaryNotUtf16(bytes)) {
    throw new CustomerDomainError('IMPORT_FILE_UNSUPPORTED_TYPE');
  }
  if (ext === 'xlsx' || ext === 'xls') {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }
  return 'csv';
}

export function readSpreadsheet(
  bytes: Buffer,
  options: { filename?: string; sheet?: string; timeoutMs?: number } = {},
): ParsedSpreadsheet {
  if (bytes.length === 0) {
    throw new CustomerDomainError('IMPORT_FILE_EMPTY');
  }
  if (bytes.length > MAX_IMPORT_FILE_BYTES) {
    throw new CustomerDomainError('IMPORT_FILE_TOO_LARGE');
  }

  const deadlineMs = performance.now() + (options.timeoutMs ?? MAX_IMPORT_READ_MS);
  const fileType = detectFileType(bytes, options.filename);
  let grid: RawSheetGrid;
  if (fileType === 'xlsx') {
    grid = readXlsxWorkbook(bytes, options.sheet, deadlineMs);
  } else if (fileType === 'xls') {
    grid = readXlsWorkbook(bytes, options.sheet, deadlineMs);
  } else {
    grid = readCsvWorkbook(bytes, deadlineMs);
  }

  let headerRowIdx = -1;
  for (let i = 0; i < grid.rows.length; i += 1) {
    const row = grid.rows[i] ?? [];
    if (row.some((cell) => cell.value.length > 0)) {
      headerRowIdx = i;
      break;
    }
  }
  if (headerRowIdx === -1) {
    throw new CustomerDomainError('IMPORT_FILE_EMPTY');
  }

  const rawHeaders = grid.rows[headerRowIdx] ?? [];
  let maxCols = rawHeaders.length;
  for (let i = headerRowIdx + 1; i < grid.rows.length; i += 1) {
    const len = grid.rows[i]?.length ?? 0;
    if (len > maxCols) maxCols = len;
  }

  const headers: string[] = [];
  for (let col = 0; col < maxCols; col += 1) {
    const text = rawHeaders[col]?.value ?? '';
    headers.push(text.length > 0 ? text : `Colonne ${col + 1}`);
  }

  const dataRows: ParsedDataRow[] = [];
  let skippedEmptyRows = 0;
  let formulaCellCount = rawHeaders.filter((cell) => cell.hadFormula).length;

  for (let i = headerRowIdx + 1; i < grid.rows.length; i += 1) {
    const rawRow = grid.rows[i] ?? [];
    const hasContent = rawRow.some((cell) => cell.value.length > 0);
    if (!hasContent) {
      skippedEmptyRows += 1;
      continue;
    }
    const normalizedCells: ImportCell[] = [];
    for (let col = 0; col < maxCols; col += 1) {
      const cell = rawRow[col] ?? { value: '' };
      if (cell.hadFormula) formulaCellCount += 1;
      normalizedCells.push(cell);
    }
    dataRows.push({ rowNumber: i + 1, cells: normalizedCells });
    if (dataRows.length > MAX_IMPORT_ROWS) {
      throw new CustomerDomainError('IMPORT_FILE_TOO_MANY_ROWS');
    }
  }

  if (dataRows.length === 0) {
    throw new CustomerDomainError('IMPORT_FILE_EMPTY');
  }

  return {
    fileType,
    sheets: grid.sheetNames,
    selectedSheet: grid.selectedSheet,
    headers,
    rows: dataRows,
    totalRows: dataRows.length,
    skippedEmptyRows,
    formulaCellCount,
  };
}
