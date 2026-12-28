import { CustomerDomainError } from '../../customer-domain/errors/customer-domain.error.js';
import {
  assertWithinDeadline,
  clampCellText,
  isFormulaPrefix,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  type ImportCell,
  type RawSheetGrid,
} from './import-limits.js';

function decodeCsvText(bytes: Buffer): string {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(3));
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le', { fatal: false }).decode(bytes.subarray(2));
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder('utf-16be', { fatal: false }).decode(bytes.subarray(2));
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252', { fatal: false }).decode(bytes);
  }
}

function countDelimiter(line: string, delimiter: string): number {
  let count = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && ch === delimiter) {
      count += 1;
    }
  }
  return count;
}

function detectDelimiter(text: string): string {
  const sampleLines: string[] = [];
  let start = 0;
  for (let i = 0; i <= text.length && sampleLines.length < 5; i += 1) {
    if (i === text.length || text[i] === '\n') {
      const line = text.slice(start, i).replace(/\r$/, '');
      if (line.trim().length > 0) sampleLines.push(line);
      start = i + 1;
    }
  }
  if (sampleLines.length === 0) return ';';
  const candidates = [';', ',', '\t'] as const;
  let best: string = ';';
  let bestScore = 0;
  for (const candidate of candidates) {
    const counts = sampleLines.map((line) => countDelimiter(line, candidate));
    const total = counts.reduce((sum, n) => sum + n, 0);
    if (total > bestScore) {
      bestScore = total;
      best = candidate;
    }
  }
  return best;
}

export function readCsvWorkbook(bytes: Buffer, deadlineMs: number): RawSheetGrid {
  const text = decodeCsvText(bytes);
  const delimiter = detectDelimiter(text);
  const rows: ImportCell[][] = [];
  let currentRow: ImportCell[] = [];
  let field = '';
  let inQuotes = false;
  let sawFieldContent = false;
  let nonEmptyRows = 0;

  const pushCell = () => {
    if (currentRow.length >= MAX_IMPORT_COLUMNS) return;
    const value = clampCellText(field);
    currentRow.push({
      value,
      ...(isFormulaPrefix(value) ? { hadFormula: true } : {}),
    });
    field = '';
    sawFieldContent = false;
  };

  const pushRow = () => {
    const hasData = currentRow.some((cell) => cell.value.length > 0);
    if (hasData) {
      nonEmptyRows += 1;
      if (nonEmptyRows > MAX_IMPORT_ROWS + 1) {
        throw new CustomerDomainError('IMPORT_FILE_TOO_MANY_ROWS');
      }
    }
    rows.push(currentRow);
    currentRow = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    if ((i & 4095) === 0) assertWithinDeadline(deadlineMs);
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (field.length <= 2_000) field += ch;
      }
      continue;
    }

    if (ch === '"' && !sawFieldContent && field.trim().length === 0) {
      field = '';
      inQuotes = true;
      sawFieldContent = true;
      continue;
    }

    if (ch === delimiter) {
      pushCell();
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      pushCell();
      pushRow();
      continue;
    }

    if (field.length <= 2_000) field += ch;
    if (ch !== ' ' && ch !== '\t') sawFieldContent = true;
  }

  if (inQuotes) {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }
  if (sawFieldContent || field.length > 0 || currentRow.length > 0) {
    pushCell();
    pushRow();
  }

  return {
    sheetNames: ['CSV'],
    selectedSheet: 'CSV',
    rows,
  };
}
