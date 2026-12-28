import { describe, expect, it, vi } from 'vitest';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { suggestColumnMapping } from './column-matcher.js';
import { buildImportTemplateCsv, buildImportTemplateXlsx, buildZipBuffer } from './import-template.js';
import { MemberImportsService } from './member-imports.service.js';
import { excelSerialToIsoDate } from './reader/excel-dates.js';
import { MAX_IMPORT_FILE_BYTES } from './reader/import-limits.js';
import { readSpreadsheet } from './reader/spreadsheet-reader.js';
import { normalizeImportDate, normalizePreviewRow } from './row-normalizer.js';

function biffRecord(type: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header.writeUInt16LE(type, 0);
  header.writeUInt16LE(payload.length, 2);
  return Buffer.concat([header, payload]);
}

function encodeBiff8String(text: string, lenBytes: 1 | 2): Buffer {
  const utf16 = Buffer.from(text, 'utf16le');
  const head = Buffer.alloc(lenBytes + 1);
  if (lenBytes === 1) head.writeUInt8(text.length, 0);
  else head.writeUInt16LE(text.length, 0);
  head.writeUInt8(0x01, lenBytes);
  return Buffer.concat([head, utf16]);
}

function buildOle2Container(streamName: string, streamData: Buffer): Buffer {
  const sectorSize = 512;
  const paddedStreamLen = Math.max(4096, Math.ceil(streamData.length / sectorSize) * sectorSize);
  const streamSectors = paddedStreamLen / sectorSize;
  const fatSector = 0;
  const dirSector = 1;
  const dataStartSector = 2;
  const totalSectors = dataStartSector + streamSectors;

  const header = Buffer.alloc(sectorSize, 0xff);
  Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]).copy(header, 0);
  header.writeUInt16LE(0x003e, 24);
  header.writeUInt16LE(0x0003, 26);
  header.writeUInt16LE(0xfffe, 28);
  header.writeUInt16LE(9, 30);
  header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44);
  header.writeUInt32LE(dirSector, 48);
  header.writeUInt32LE(0, 52);
  header.writeUInt32LE(4096, 56);
  header.writeUInt32LE(0xfffffffe, 60);
  header.writeUInt32LE(0, 64);
  header.writeUInt32LE(0xfffffffe, 68);
  header.writeUInt32LE(0, 72);
  header.writeUInt32LE(fatSector, 76);

  const fat = Buffer.alloc(sectorSize, 0xff);
  fat.writeUInt32LE(0xfffffffd, fatSector * 4);
  fat.writeUInt32LE(0xfffffffe, dirSector * 4);
  for (let i = 0; i < streamSectors; i += 1) {
    const sect = dataStartSector + i;
    const next = i + 1 < streamSectors ? sect + 1 : 0xfffffffe;
    fat.writeUInt32LE(next, sect * 4);
  }

  const dir = Buffer.alloc(sectorSize, 0);
  const rootName = Buffer.from('Root Entry\u0000', 'utf16le');
  rootName.copy(dir, 0);
  dir.writeUInt16LE(rootName.length, 64);
  dir.writeUInt8(5, 66);
  dir.writeUInt32LE(0xffffffff, 68);
  dir.writeUInt32LE(0xffffffff, 72);
  dir.writeUInt32LE(1, 76);
  dir.writeUInt32LE(0xfffffffe, 116);
  dir.writeUInt32LE(0, 120);

  const wbName = Buffer.from(`${streamName}\u0000`, 'utf16le');
  wbName.copy(dir, 128);
  dir.writeUInt16LE(wbName.length, 128 + 64);
  dir.writeUInt8(2, 128 + 66);
  dir.writeUInt32LE(0xffffffff, 128 + 68);
  dir.writeUInt32LE(0xffffffff, 128 + 72);
  dir.writeUInt32LE(0xffffffff, 128 + 76);
  dir.writeUInt32LE(dataStartSector, 128 + 116);
  dir.writeUInt32LE(streamData.length, 128 + 120);

  const paddedStream = Buffer.alloc(paddedStreamLen, 0);
  streamData.copy(paddedStream, 0);

  return Buffer.concat([header, fat, dir, paddedStream], (1 + totalSectors) * sectorSize);
}

type FixtureCell =
  | { kind: 'str'; value: string }
  | { kind: 'num'; value: number }
  | { kind: 'date'; serial: number }
  | { kind: 'formula'; cached: number };

function buildTestXls(
  sheets: Array<{ name: string; rows: FixtureCell[][] }>,
  options: { encrypted?: boolean } = {},
): Buffer {
  const bofGlobals = biffRecord(0x0809, Buffer.from([0x00, 0x06, 0x05, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]));
  const dateMode = biffRecord(0x0022, Buffer.from([0x00, 0x00]));
  const xfGeneral = biffRecord(0x00e0, Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]));
  const xfDate = biffRecord(0x00e0, Buffer.from([0x00, 0x00, 0x0e, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]));
  const filePass = options.encrypted ? biffRecord(0x002f, Buffer.from([0x01, 0x00, 0x01, 0x00])) : Buffer.alloc(0);

  const sheetStreams: Buffer[] = sheets.map((sheet) => {
    const records: Buffer[] = [
      biffRecord(0x0809, Buffer.from([0x00, 0x06, 0x10, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])),
    ];
    sheet.rows.forEach((row, r) => {
      row.forEach((cell, c) => {
        if (cell.kind === 'str') {
          const head = Buffer.alloc(6);
          head.writeUInt16LE(r, 0);
          head.writeUInt16LE(c, 2);
          head.writeUInt16LE(0, 4);
          records.push(biffRecord(0x0204, Buffer.concat([head, encodeBiff8String(cell.value, 2)])));
        } else if (cell.kind === 'num' || cell.kind === 'date') {
          const buf = Buffer.alloc(14);
          buf.writeUInt16LE(r, 0);
          buf.writeUInt16LE(c, 2);
          buf.writeUInt16LE(cell.kind === 'date' ? 1 : 0, 4);
          buf.writeDoubleLE(cell.kind === 'date' ? cell.serial : cell.value, 6);
          records.push(biffRecord(0x0203, buf));
        } else if (cell.kind === 'formula') {
          const buf = Buffer.alloc(22);
          buf.writeUInt16LE(r, 0);
          buf.writeUInt16LE(c, 2);
          buf.writeUInt16LE(0, 4);
          buf.writeDoubleLE(cell.cached, 6);
          records.push(biffRecord(0x0006, buf));
        }
      });
    });
    records.push(biffRecord(0x000a, Buffer.alloc(0)));
    return Buffer.concat(records);
  });

  const placeholderBoundSheets = sheets.map((sheet) => {
    const fixed = Buffer.alloc(6);
    fixed.writeUInt32LE(0, 0);
    fixed.writeUInt8(0, 4);
    fixed.writeUInt8(0, 5);
    return biffRecord(0x0085, Buffer.concat([fixed, encodeBiff8String(sheet.name, 1)]));
  });
  const eofGlobals = biffRecord(0x000a, Buffer.alloc(0));
  const globalsHeaderLen =
    bofGlobals.length +
    filePass.length +
    dateMode.length +
    xfGeneral.length +
    xfDate.length +
    placeholderBoundSheets.reduce((sum, b) => sum + b.length, 0) +
    eofGlobals.length;

  let nextOffset = globalsHeaderLen;
  const boundSheets = sheets.map((sheet, idx) => {
    const fixed = Buffer.alloc(6);
    fixed.writeUInt32LE(nextOffset, 0);
    fixed.writeUInt8(0, 4);
    fixed.writeUInt8(0, 5);
    nextOffset += sheetStreams[idx]?.length ?? 0;
    return biffRecord(0x0085, Buffer.concat([fixed, encodeBiff8String(sheet.name, 1)]));
  });

  const workbookStream = Buffer.concat([
    bofGlobals,
    filePass,
    dateMode,
    xfGeneral,
    xfDate,
    ...boundSheets,
    eofGlobals,
    ...sheetStreams,
  ]);
  return buildOle2Container('Workbook', workbookStream);
}

function buildTestXlsx(sheets: Array<{ name: string; xmlRows: string }>): Buffer {
  const styles =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs>' +
    '</styleSheet>';
  const wbSheets = sheets
    .map((sheet, i) => `<sheet name="${sheet.name}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
    .join('');
  const rels = sheets
    .map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`)
    .join('');
  const files: Array<{ name: string; content: Buffer }> = [
    {
      name: 'xl/workbook.xml',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${wbSheets}</sheets></workbook>`,
        'utf8',
      ),
    },
    {
      name: 'xl/_rels/workbook.xml.rels',
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels}</Relationships>`,
        'utf8',
      ),
    },
    { name: 'xl/styles.xml', content: Buffer.from(styles, 'utf8') },
  ];
  sheets.forEach((sheet, i) => {
    files.push({
      name: `xl/worksheets/sheet${i + 1}.xml`,
      content: Buffer.from(
        `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheet.xmlRows}</sheetData></worksheet>`,
        'utf8',
      ),
    });
  });
  return buildZipBuffer(files);
}

describe('Member import reader & normalizer (Issue #810)', () => {
  it('AC1: reads identical rows from CSV, XLSX and XLS with identical normalized output', () => {
    const csv = Buffer.from(
      'Nom complet;Téléphone;Email;Formule;Date de fin\r\n' +
        'Fatima Zahra El Alami;600000001;fatima@exemple.ma;Mensuel;15/03/2027\r\n' +
        'أمينة الإدريسي;0600000002;;Annuel;2027-03-15\r\n',
      'utf8',
    );
    const xlsx = buildTestXlsx([
      {
        name: 'Membres',
        xmlRows:
          '<row r="1"><c r="A1" t="inlineStr"><is><t>Nom complet</t></is></c><c r="B1" t="inlineStr"><is><t>Téléphone</t></is></c><c r="C1" t="inlineStr"><is><t>Email</t></is></c><c r="D1" t="inlineStr"><is><t>Formule</t></is></c><c r="E1" t="inlineStr"><is><t>Date de fin</t></is></c></row>' +
          '<row r="2"><c r="A2" t="inlineStr"><is><t>Fatima Zahra El Alami</t></is></c><c r="B2"><v>600000001</v></c><c r="C2" t="inlineStr"><is><t>fatima@exemple.ma</t></is></c><c r="D2" t="inlineStr"><is><t>Mensuel</t></is></c><c r="E2" s="1"><v>46461</v></c></row>' +
          '<row r="3"><c r="A3" t="inlineStr"><is><t>أمينة الإدريسي</t></is></c><c r="B3" t="inlineStr"><is><t>0600000002</t></is></c><c r="D3" t="inlineStr"><is><t>Annuel</t></is></c><c r="E3" s="1"><v>46461</v></c></row>',
      },
    ]);
    const xls = buildTestXls([
      {
        name: 'Membres',
        rows: [
          [
            { kind: 'str', value: 'Nom complet' },
            { kind: 'str', value: 'Téléphone' },
            { kind: 'str', value: 'Email' },
            { kind: 'str', value: 'Formule' },
            { kind: 'str', value: 'Date de fin' },
          ],
          [
            { kind: 'str', value: 'Fatima Zahra El Alami' },
            { kind: 'num', value: 600000001 },
            { kind: 'str', value: 'fatima@exemple.ma' },
            { kind: 'str', value: 'Mensuel' },
            { kind: 'date', serial: 46461 },
          ],
          [
            { kind: 'str', value: 'أمينة الإدريسي' },
            { kind: 'str', value: '0600000002' },
            { kind: 'str', value: '' },
            { kind: 'str', value: 'Annuel' },
            { kind: 'date', serial: 46461 },
          ],
        ],
      },
    ]);

    const parsedCsv = readSpreadsheet(csv, { filename: 'membres.csv' });
    const parsedXlsx = readSpreadsheet(xlsx, { filename: 'membres.xlsx' });
    const parsedXls = readSpreadsheet(xls, { filename: 'membres.xls' });

    const normalizeAll = (parsed: ReturnType<typeof readSpreadsheet>) => {
      const mapping = suggestColumnMapping(parsed.headers);
      return {
        headers: parsed.headers,
        mapping,
        rows: parsed.rows.map((row) => normalizePreviewRow(row, mapping).normalized),
      };
    };

    const outCsv = normalizeAll(parsedCsv);
    const outXlsx = normalizeAll(parsedXlsx);
    const outXls = normalizeAll(parsedXls);

    expect(outXlsx).toEqual(outCsv);
    expect(outXls).toEqual(outCsv);
    expect(outCsv.rows).toEqual([
      {
        fullName: 'Fatima Zahra El Alami',
        phone: '+212600000001',
        email: 'fatima@exemple.ma',
        planName: 'Mensuel',
        endDate: '2027-03-15',
      },
      {
        fullName: 'أمينة الإدريسي',
        phone: '+212600000002',
        email: null,
        planName: 'Annuel',
        endDate: '2027-03-15',
      },
    ]);
  });

  it('AC2: decodes French semicolon CSV in Windows-1252 preserving accents and skips empty rows', () => {
    const win1252Bytes = Buffer.from([
      ...Buffer.from('Nom complet;T', 'ascii'), 0xe9, ...Buffer.from('l', 'ascii'), 0xe9, ...Buffer.from('phone;Formule\r\n', 'ascii'),
      ...Buffer.from('H', 'ascii'), 0xe9, ...Buffer.from('l', 'ascii'), 0xe8, ...Buffer.from('ne C', 'ascii'), 0xf4, ...Buffer.from('t', 'ascii'), 0xe9, ...Buffer.from(';0600000009;', 'ascii'), 0xc9, ...Buffer.from('t', 'ascii'), 0xe9, ...Buffer.from('\r\n', 'ascii'),
      ...Buffer.from(';;\r\n', 'ascii'),
    ]);
    const parsed = readSpreadsheet(win1252Bytes, { filename: 'excel-fr.csv' });
    expect(parsed.headers).toEqual(['Nom complet', 'Téléphone', 'Formule']);
    expect(parsed.totalRows).toBe(1);
    expect(parsed.skippedEmptyRows).toBe(1);
    expect(parsed.rows[0]?.cells.map((c) => c.value)).toEqual(['Hélène Côté', '0600000009', 'Été']);
  });

  it('AC3 & AC4: normalizes Moroccan phones without leading zero and rejects unclear dates', () => {
    expect(excelSerialToIsoDate(46461, false)).toBe('2027-03-15');
    expect(normalizeImportDate('15/03/2027')).toBe('2027-03-15');
    expect(normalizeImportDate('2027-03-15')).toBe('2027-03-15');
    expect(normalizeImportDate('15/03/27')).toBeNull();
    expect(normalizeImportDate('03/15/2027')).toBeNull();
    expect(normalizeImportDate('31/02/2027')).toBeNull();
    expect(normalizeImportDate('mars 2027')).toBeNull();

    const row = normalizePreviewRow(
      {
        rowNumber: 2,
        cells: [
          { value: 'Hamza' },
          { value: '612345678' },
          { value: '03/15/2027' },
        ],
      },
      ['fullName', 'phone', 'endDate'],
    );
    expect(row.normalized.phone).toBe('+212612345678');
    expect(row.normalized.endDate).toBeNull();
    expect(row.errors).toEqual([{ field: 'endDate', code: 'UNCLEAR_DATE' }]);
  });

  it('AC5: refuses empty, damaged, oversized, password-protected and unsupported files with clear codes', () => {
    const expectCode = (fn: () => unknown, code: string) => {
      try {
        fn();
        expect.unreachable(`Expected ${code}`);
      } catch (err) {
        expect(err).toBeInstanceOf(CustomerDomainError);
        expect((err as CustomerDomainError).getResponse()).toMatchObject({ code });
      }
    };

    expectCode(() => readSpreadsheet(Buffer.alloc(0)), 'IMPORT_FILE_EMPTY');
    expectCode(() => readSpreadsheet(Buffer.alloc(MAX_IMPORT_FILE_BYTES + 1, 0x41)), 'IMPORT_FILE_TOO_LARGE');
    expectCode(() => readSpreadsheet(Buffer.from('%PDF-1.7\n...', 'ascii'), { filename: 'doc.pdf' }), 'IMPORT_FILE_UNSUPPORTED_TYPE');
    expectCode(() => readSpreadsheet(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]), { filename: 'img.png' }), 'IMPORT_FILE_UNSUPPORTED_TYPE');
    expectCode(() => readSpreadsheet(Buffer.from('PK\x03\x04corrupted', 'binary'), { filename: 'bad.xlsx' }), 'IMPORT_FILE_DAMAGED');
    expectCode(() => readSpreadsheet(Buffer.from('"unterminated', 'utf8'), { filename: 'bad.csv' }), 'IMPORT_FILE_DAMAGED');

    const encryptedXls = buildTestXls([{ name: 'Sheet1', rows: [[{ kind: 'str', value: 'A' }]] }], { encrypted: true });
    expectCode(() => readSpreadsheet(encryptedXls, { filename: 'secret.xls' }), 'IMPORT_FILE_PASSWORD_PROTECTED');

    const encryptedXlsxOle = buildOle2Container('EncryptedPackage', Buffer.alloc(64, 0));
    expectCode(() => readSpreadsheet(encryptedXlsxOle, { filename: 'secret.xlsx' }), 'IMPORT_FILE_PASSWORD_PROTECTED');
  });

  it('AC6: never executes formulas in CSV, XLSX or XLS and counts formula cells', () => {
    const csv = Buffer.from('Nom complet;Téléphone\n=1+1;0600000001\n', 'utf8');
    const parsedCsv = readSpreadsheet(csv, { filename: 'f.csv' });
    expect(parsedCsv.formulaCellCount).toBe(1);
    expect(parsedCsv.rows[0]?.cells[0]?.value).toBe('=1+1');

    const xlsx = buildTestXlsx([
      {
        name: 'Sheet1',
        xmlRows:
          '<row r="1"><c r="A1" t="inlineStr"><is><t>Nom complet</t></is></c></row>' +
          '<row r="2"><c r="A2" t="str"><f>HYPERLINK("https://evil.example")</f><v>CachedName</v></c></row>',
      },
    ]);
    const parsedXlsx = readSpreadsheet(xlsx, { filename: 'f.xlsx' });
    expect(parsedXlsx.formulaCellCount).toBe(1);
    expect(parsedXlsx.rows[0]?.cells[0]?.value).toBe('CachedName');

    const xls = buildTestXls([
      {
        name: 'Sheet1',
        rows: [[{ kind: 'str', value: 'Nom complet' }], [{ kind: 'formula', cached: 42 }]],
      },
    ]);
    const parsedXls = readSpreadsheet(xls, { filename: 'f.xls' });
    expect(parsedXls.formulaCellCount).toBe(1);
    expect(parsedXls.rows[0]?.cells[0]?.value).toBe('42');
  });

  it('handles self-closing empty cells in XLSX without swallowing adjacent cells', () => {
    const xlsx = buildTestXlsx([
      {
        name: 'Sheet1',
        xmlRows:
          '<row r="1"><c r="A1" t="inlineStr"><is><t>Nom complet</t></is></c><c r="B1" t="inlineStr"><is><t>Téléphone</t></is></c></row>' +
          '<row r="2"><c r="A2"/><c r="B2"><v>600000005</v></c></row>',
      },
    ]);
    const parsed = readSpreadsheet(xlsx, { filename: 'empty-cell.xlsx' });
    expect(parsed.rows[0]?.cells.map((c) => c.value)).toEqual(['', '600000005']);
  });

  it('AC7: refuses a zip bomb (small compressed file expanding past 20 MiB) without crashing', () => {
    const huge = Buffer.alloc(22 * 1024 * 1024, 0x20);
    const bomb = buildZipBuffer([
      { name: 'xl/workbook.xml', content: Buffer.from('<workbook/>', 'utf8') },
      { name: 'xl/_rels/workbook.xml.rels', content: Buffer.from('<Relationships/>', 'utf8') },
      { name: 'xl/worksheets/sheet1.xml', content: huge },
    ]);
    expect(bomb.length).toBeLessThan(100_000);
    try {
      readSpreadsheet(bomb, { filename: 'bomb.xlsx' });
      expect.unreachable('Expected IMPORT_FILE_UNPACKED_TOO_LARGE');
    } catch (err) {
      expect(err).toBeInstanceOf(CustomerDomainError);
      expect((err as CustomerDomainError).getResponse()).toMatchObject({
        code: 'IMPORT_FILE_UNPACKED_TOO_LARGE',
      });
    }
  });

  it('generates valid French XLSX and CSV templates with 3 invented examples and guide sheet', () => {
    const xlsxBytes = buildImportTemplateXlsx();
    const parsedXlsx = readSpreadsheet(xlsxBytes, { filename: 'modele.xlsx' });
    expect(parsedXlsx.sheets).toEqual(['Membres', "Mode d'emploi"]);
    expect(parsedXlsx.selectedSheet).toBe('Membres');
    expect(parsedXlsx.totalRows).toBe(3);

    const parsedGuide = readSpreadsheet(xlsxBytes, { filename: 'modele.xlsx', sheet: "Mode d'emploi" });
    expect(parsedGuide.selectedSheet).toBe("Mode d'emploi");
    expect(parsedGuide.rows.some((r) => r.cells[0]?.value === 'Formule et Date de fin')).toBe(true);

    const csvBytes = buildImportTemplateCsv();
    const parsedCsv = readSpreadsheet(csvBytes, { filename: 'modele.csv' });
    expect(parsedCsv.totalRows).toBe(3);
  });

  it('enforces owner-only, active-organization and site-scoped RBAC in MemberImportsService', async () => {
    const orgId = '11111111-1111-4111-8111-111111111111';
    const siteId = '22222222-2222-4222-8222-222222222222';
    const user = { id: '33333333-3333-4333-8333-333333333333', email: 'owner@exemple.ma' };

    const makeGate = (role: string, status: string, siteExists = true) => ({
      withAllowedIdentityRead: vi.fn(async (_u, fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          select: () => ({
            from: () => ({
              innerJoin: () => ({
                where: async () => [{
                  membershipId: '44444444-4444-4444-8444-444444444444',
                  role,
                  customRoleId: null,
                  organizationStatus: status,
                  siteIds: [],
                  permissionKeys: [],
                }],
              }),
              where: () => ({
                limit: async () => (siteExists ? [{ id: siteId }] : []),
              }),
            }),
          }),
        };
        return fn(tx);
      }),
    });

    const expectRejectCode = async (promise: Promise<unknown>, code: string) => {
      try {
        await promise;
        expect.unreachable(`Expected ${code}`);
      } catch (err) {
        expect(err).toBeInstanceOf(CustomerDomainError);
        expect((err as CustomerDomainError).getResponse()).toMatchObject({ code });
      }
    };

    const deniedService = new MemberImportsService(makeGate('manager', 'active') as never);
    await expectRejectCode(deniedService.downloadTemplate(user, orgId, 'xlsx'), 'FORBIDDEN');

    const suspendedService = new MemberImportsService(makeGate('owner', 'suspended') as never);
    await expectRejectCode(suspendedService.downloadTemplate(user, orgId, 'xlsx'), 'ORGANIZATION_NOT_ACTIVE');

    const wrongSiteService = new MemberImportsService(makeGate('owner', 'active', false) as never);
    const makeUpload = (buf: Buffer, filename: string) => ({
      headers: { 'x-import-filename': filename },
      async *[Symbol.asyncIterator]() {
        yield buf;
      },
    });
    await expectRejectCode(
      wrongSiteService.inspectFile(user, orgId, siteId, undefined, makeUpload(Buffer.from('A\n1\n'), 'a.csv')),
      'NOT_FOUND',
    );

    const okService = new MemberImportsService(makeGate('owner', 'active', true) as never);
    const inspected = await okService.inspectFile(
      user,
      orgId,
      siteId,
      undefined,
      makeUpload(buildImportTemplateXlsx(), 'modele.xlsx'),
    );
    expect(inspected.siteId).toBe(siteId);
    expect(inspected.fileType).toBe('xlsx');
    expect(inspected.sheets).toEqual(['Membres', "Mode d'emploi"]);
    expect(inspected.totalRows).toBe(3);
    expect(inspected.previewRows[0]?.normalized.fullName).toBe('Fatima Zahra El Alami');
    expect(inspected.previewRows[0]?.normalized.phone).toBe('+212600000001');
    expect(inspected.previewRows[0]?.normalized.endDate).toBe('2027-03-15');
  });
});
