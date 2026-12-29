import { describe, expect, it } from 'vitest';

import { refusedRowsCsvChunks, type RefusedImportRow } from './refused-csv.js';
import { normalizeDraftRow } from './row-normalizer.js';

function row(overrides: Partial<RefusedImportRow> = {}): RefusedImportRow {
  return {
    rowNumber: 2,
    fullName: 'Amina B',
    phone: '+212600000001',
    unreadablePhone: null,
    email: 'amina@example.test',
    unreadableEmail: null,
    planName: 'Mensuel',
    endDate: '2027-03-15',
    unreadableEndDate: null,
    refusalReason: 'DUPLICATE_MEMBER',
    ...overrides,
  };
}

function text(chunks: Iterable<string>): string {
  return [...chunks].join('');
}

describe('member import refused CSV', () => {
  it('writes a UTF-8 BOM, semicolon header and normalized rows that the normal import can read again', () => {
    const csv = text(refusedRowsCsvChunks([row()]));
    const lines = csv.split('\r\n');
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(lines[0]).toBe('\uFEFF"Ligne";"Nom complet";"Téléphone";"Email";"Formule";"Date de fin";"Motif"');
    expect(lines[1]).toBe('"2";"Amina B";"\'+212600000001";"amina@example.test";"Mensuel";"2027-03-15";"Membre déjà existant (même téléphone ou nom proche)"');
    expect(lines.at(-1)).toBe('');
  });

  it('falls back to the unreadable original values and labels every refusal reason', () => {
    const csv = text(refusedRowsCsvChunks([
      row({
        rowNumber: 3, fullName: null, phone: null, unreadablePhone: 'pas-un-numero',
        email: null, unreadableEmail: 'pas-un-email', planName: null, endDate: null,
        unreadableEndDate: 'demain', refusalReason: 'INVALID_ROW',
      }),
      row({ rowNumber: 4, refusalReason: 'DUPLICATE_ROW' }),
    ]));
    expect(csv).toContain('"3";"";"pas-un-numero";"pas-un-email";"";"demain";"Ligne invalide"');
    expect(csv).toContain('"Doublon dans le fichier"');
  });

  it('quotes special characters and neutralizes spreadsheet formulas after leading spaces', () => {
    const csv = text(refusedRowsCsvChunks([
      row({
        fullName: 'Sara "La" Grande',
        phone: '=1+1',
        email: '+cmd|calc',
        planName: ' @SUM(A1:A2)',
        endDate: '-2',
      }),
      row({ rowNumber: 3, fullName: '\u200b=HYPERLINK("https://example.test")', phone: null }),
    ]));
    expect(csv).toContain('"Sara ""La"" Grande";"\'=1+1";"\'+cmd|calc";"\' @SUM(A1:A2)";"\'-2"');
    expect(csv).toContain('"\'\u200b=HYPERLINK(""https://example.test"")"');
  });

  it('unescapes guarded cells on import without touching other leading apostrophes', () => {
    const guarded = normalizeDraftRow(
      {
        rowNumber: 2,
        cells: [
          { value: "'=Amina" },
          { value: "'+212600000001" },
          { value: "'amina@example.test" },
        ],
      },
      ['fullName', 'phone', 'email'],
    );
    expect(guarded.normalized).toMatchObject({
      fullName: '=Amina',
      phone: '+212600000001',
      email: "'amina@example.test",
    });
    expect(guarded.errors).toEqual([]);

    const untouched = normalizeDraftRow(
      {
        rowNumber: 2,
        cells: [
          { value: "''=Amina" },
          { value: "'0612345678" },
          { value: "'amina@example.test" },
        ],
      },
      ['fullName', 'phone', 'email'],
    );
    expect(untouched.normalized.fullName).toBe("''=Amina");
    expect(untouched.normalized.phone).toBeNull();
    expect(untouched.unreadable.phone).toBe("'0612345678");
  });

  it('yields bounded chunks whose concatenation is the same CSV', () => {
    const rows = Array.from({ length: 900 }, (_, index) => row({
      rowNumber: index + 2, fullName: `Membre ${index} ${'x'.repeat(100)}`,
    }));
    const chunks = [...refusedRowsCsvChunks(rows)];
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => Buffer.byteLength(chunk) <= 64 * 1024 + 500)).toBe(true);
    expect(text(chunks)).toBe(text(refusedRowsCsvChunks(rows)));
  });
});
