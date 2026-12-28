import { normalizePhone } from '../customer-domain/validation/phone.js';
import { date as validateIsoDate, email as validateEmail } from '../customer-domain/validation/scalars.js';
import type { ImportTargetField } from './column-matcher.js';
import type { ParsedDataRow } from './reader/spreadsheet-reader.js';

const MAX_MEMBER_FULL_NAME_LENGTH = 200;

export type ImportCellErrorCode = 'NAME_TOO_LONG' | 'INVALID_PHONE' | 'INVALID_EMAIL' | 'UNCLEAR_DATE';

export type ImportCellError = {
  field: ImportTargetField;
  code: ImportCellErrorCode;
};

export type NormalizedPreviewRow = {
  rowNumber: number;
  cells: string[];
  normalized: {
    fullName: string | null;
    phone: string | null;
    email: string | null;
    planName: string | null;
    endDate: string | null;
  };
  errors: ImportCellError[];
  hasFormula: boolean;
};

function isValidIsoCalendarDate(iso: string): boolean {
  try {
    validateIsoDate(iso);
    return true;
  } catch {
    return false;
  }
}

export function normalizeImportDate(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoMatch = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(trimmed);
  if (isoMatch) {
    return isValidIsoCalendarDate(trimmed) ? trimmed : null;
  }

  const frMatch = /^([0-9]{1,2})\/([0-9]{1,2})\/([0-9]{4})$/.exec(trimmed);
  if (frMatch) {
    const day = (frMatch[1] ?? '').padStart(2, '0');
    const month = (frMatch[2] ?? '').padStart(2, '0');
    const year = frMatch[3] ?? '';
    const iso = `${year}-${month}-${day}`;
    return isValidIsoCalendarDate(iso) ? iso : null;
  }

  return null;
}

export function normalizePreviewRow(
  row: ParsedDataRow,
  mapping: ReadonlyArray<ImportTargetField | null>,
): NormalizedPreviewRow {
  const values = new Map<ImportTargetField, string>();
  const errors: ImportCellError[] = [];
  let hasFormula = false;

  row.cells.forEach((cell, idx) => {
    if (cell.hadFormula) hasFormula = true;
    const field = mapping[idx];
    if (!field || !cell.value) return;
    if (!values.has(field)) values.set(field, cell.value);
  });

  const fullName = values.get('fullName');
  const combinedName = fullName
    ? fullName.trim()
    : [values.get('firstName')?.trim(), values.get('lastName')?.trim()].filter(Boolean).join(' ') || null;

  if (combinedName && combinedName.length > MAX_MEMBER_FULL_NAME_LENGTH) {
    errors.push({ field: 'fullName', code: 'NAME_TOO_LONG' });
  }

  let normalizedPhone: string | null = null;
  const rawPhone = values.get('phone');
  if (rawPhone) {
    const parsed = normalizePhone(rawPhone);
    if (parsed) {
      normalizedPhone = parsed;
    } else {
      errors.push({ field: 'phone', code: 'INVALID_PHONE' });
    }
  }

  let normalizedEmail: string | null = null;
  const rawEmail = values.get('email');
  if (rawEmail) {
    try {
      normalizedEmail = validateEmail(rawEmail);
    } catch {
      errors.push({ field: 'email', code: 'INVALID_EMAIL' });
    }
  }

  let normalizedEndDate: string | null = null;
  const rawEndDate = values.get('endDate');
  if (rawEndDate) {
    const parsed = normalizeImportDate(rawEndDate);
    if (parsed) {
      normalizedEndDate = parsed;
    } else {
      errors.push({ field: 'endDate', code: 'UNCLEAR_DATE' });
    }
  }

  return {
    rowNumber: row.rowNumber,
    cells: row.cells.map((cell) => cell.value),
    normalized: {
      fullName: combinedName,
      phone: normalizedPhone,
      email: normalizedEmail,
      planName: values.get('planName')?.trim() || null,
      endDate: normalizedEndDate,
    },
    errors,
    hasFormula,
  };
}
