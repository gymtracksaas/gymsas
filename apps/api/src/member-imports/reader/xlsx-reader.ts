import { inflateRawSync } from 'node:zlib';
import { CustomerDomainError } from '../../customer-domain/errors/customer-domain.error.js';
import { excelSerialToIsoDate, isExcelDateFormat } from './excel-dates.js';
import {
  assertWithinDeadline,
  clampCellText,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  MAX_IMPORT_UNPACKED_BYTES,
  MAX_ZIP_ENTRIES,
  type ImportCell,
  type RawSheetGrid,
} from './import-limits.js';

type ZipEntry = {
  name: string;
  flags: number;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
};

function findEocdOffset(bytes: Buffer): number {
  const minOffset = Math.max(0, bytes.length - 65_557);
  for (let i = bytes.length - 22; i >= minOffset; i -= 1) {
    if (
      bytes[i] === 0x50 &&
      bytes[i + 1] === 0x4b &&
      bytes[i + 2] === 0x05 &&
      bytes[i + 3] === 0x06
    ) {
      return i;
    }
  }
  throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
}

function readZipDirectory(bytes: Buffer, deadlineMs: number): Map<string, ZipEntry> {
  if (bytes.length < 22) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  const eocdOffset = findEocdOffset(bytes);
  const entryCount = bytes.readUInt16LE(eocdOffset + 10);
  const cdSize = bytes.readUInt32LE(eocdOffset + 12);
  const cdOffset = bytes.readUInt32LE(eocdOffset + 16);
  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new CustomerDomainError('IMPORT_FILE_UNPACKED_TOO_LARGE');
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }

  const entries = new Map<string, ZipEntry>();
  let offset = cdOffset;
  let declaredUnpackedTotal = 0;

  for (let i = 0; i < entryCount; i += 1) {
    assertWithinDeadline(deadlineMs);
    if (offset + 46 > bytes.length || bytes.readUInt32LE(offset) !== 0x02014b50) {
      throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    }
    const flags = bytes.readUInt16LE(offset + 8);
    if ((flags & 0x0001) !== 0) {
      throw new CustomerDomainError('IMPORT_FILE_PASSWORD_PROTECTED');
    }
    const method = bytes.readUInt16LE(offset + 10);
    const compressedSize = bytes.readUInt32LE(offset + 20);
    const uncompressedSize = bytes.readUInt32LE(offset + 24);
    const nameLen = bytes.readUInt16LE(offset + 28);
    const extraLen = bytes.readUInt16LE(offset + 30);
    const commentLen = bytes.readUInt16LE(offset + 32);
    const localHeaderOffset = bytes.readUInt32LE(offset + 42);
    const nameStart = offset + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd + extraLen + commentLen > bytes.length) {
      throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    }
    declaredUnpackedTotal += uncompressedSize;
    if (declaredUnpackedTotal > MAX_IMPORT_UNPACKED_BYTES) {
      throw new CustomerDomainError('IMPORT_FILE_UNPACKED_TOO_LARGE');
    }
    const rawName = bytes.subarray(nameStart, nameEnd).toString('utf8').replace(/^\/+/, '');
    entries.set(rawName, {
      name: rawName,
      flags,
      method,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
    offset = nameEnd + extraLen + commentLen;
  }
  return entries;
}

function extractEntryText(
  bytes: Buffer,
  entry: ZipEntry,
  budget: { remaining: number },
): string {
  const lh = entry.localHeaderOffset;
  if (lh + 30 > bytes.length || bytes.readUInt32LE(lh) !== 0x04034b50) {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }
  const lhFlags = bytes.readUInt16LE(lh + 6);
  if ((lhFlags & 0x0001) !== 0) {
    throw new CustomerDomainError('IMPORT_FILE_PASSWORD_PROTECTED');
  }
  const nameLen = bytes.readUInt16LE(lh + 26);
  const extraLen = bytes.readUInt16LE(lh + 28);
  const dataStart = lh + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > bytes.length) {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }
  const slice = bytes.subarray(dataStart, dataEnd);
  let unpacked: Buffer;
  if (entry.method === 0) {
    if (slice.length > budget.remaining) {
      throw new CustomerDomainError('IMPORT_FILE_UNPACKED_TOO_LARGE');
    }
    unpacked = slice;
  } else if (entry.method === 8) {
    try {
      unpacked = inflateRawSync(slice, { maxOutputLength: budget.remaining });
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      if (code === 'ERR_BUFFER_TOO_LARGE') {
        throw new CustomerDomainError('IMPORT_FILE_UNPACKED_TOO_LARGE');
      }
      throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    }
  } else {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }
  budget.remaining -= unpacked.length;
  if (budget.remaining < 0) {
    throw new CustomerDomainError('IMPORT_FILE_UNPACKED_TOO_LARGE');
  }
  const xml = unpacked.toString('utf8');
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }
  return xml;
}

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|lt|gt|quot|apos|amp);/g,
    (match, hex: string | undefined, dec: string | undefined) => {
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      }
      if (dec !== undefined) {
        const code = Number.parseInt(dec, 10);
        return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : '';
      }
      switch (match) {
        case '&lt;': return '<';
        case '&gt;': return '>';
        case '&quot;': return '"';
        case '&apos;': return "'";
        case '&amp;': return '&';
        default: return match;
      }
    },
  );
}

function readAttr(tag: string, name: string): string | undefined {
  const escaped = name.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\s)${escaped}=(?:"([^"]*)"|'([^']*)')`).exec(tag);
  if (!match) return undefined;
  return decodeXmlEntities(match[1] ?? match[2] ?? '');
}

function parseWorkbookMeta(workbookXml: string): {
  date1904: boolean;
  sheets: Array<{ name: string; relId: string }>;
} {
  const prMatch = /<workbookPr\b[^>]*>/.exec(workbookXml);
  const date1904Attr = prMatch ? readAttr(prMatch[0], 'date1904') : undefined;
  const date1904 = date1904Attr === '1' || date1904Attr === 'true';

  const sheets: Array<{ name: string; relId: string }> = [];
  const sheetPattern = /<sheet\b[^>]*>/g;
  for (let m = sheetPattern.exec(workbookXml); m !== null; m = sheetPattern.exec(workbookXml)) {
    const name = readAttr(m[0], 'name');
    const relId = readAttr(m[0], 'r:id') ?? readAttr(m[0], 'id');
    if (name && relId) sheets.push({ name, relId });
  }
  return { date1904, sheets };
}

function parseWorkbookRels(relsXml: string): Map<string, string> {
  const map = new Map<string, string>();
  const relPattern = /<Relationship\b[^>]*>/g;
  for (let m = relPattern.exec(relsXml); m !== null; m = relPattern.exec(relsXml)) {
    const id = readAttr(m[0], 'Id');
    const target = readAttr(m[0], 'Target');
    if (!id || !target) continue;
    if (/^[a-z]+:/i.test(target) || target.includes('..')) continue;
    const normalized = target.startsWith('/') ? target.slice(1) : target.startsWith('xl/') ? target : `xl/${target}`;
    map.set(id, normalized);
  }
  return map;
}

function parseSharedStrings(xml: string, deadlineMs: number): string[] {
  const strings: string[] = [];
  const siPattern = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  let count = 0;
  for (let m = siPattern.exec(xml); m !== null; m = siPattern.exec(xml)) {
    count += 1;
    if ((count & 1023) === 0) assertWithinDeadline(deadlineMs);
    const body = m[1] ?? '';
    let value = '';
    const tPattern = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
    for (let tm = tPattern.exec(body); tm !== null; tm = tPattern.exec(body)) {
      value += decodeXmlEntities(tm[1] ?? '');
    }
    strings.push(value);
  }
  return strings;
}

function parseDateStyles(stylesXml: string): boolean[] {
  const customFormats = new Map<number, string>();
  const fmtPattern = /<numFmt\b[^>]*>/g;
  for (let m = fmtPattern.exec(stylesXml); m !== null; m = fmtPattern.exec(stylesXml)) {
    const idStr = readAttr(m[0], 'numFmtId');
    const code = readAttr(m[0], 'formatCode');
    if (idStr !== undefined && code !== undefined) {
      const id = Number.parseInt(idStr, 10);
      if (Number.isInteger(id)) customFormats.set(id, code);
    }
  }
  const cellXfsMatch = /<cellXfs\b[^>]*>([\s\S]*?)<\/cellXfs>/.exec(stylesXml);
  if (!cellXfsMatch) return [];
  const flags: boolean[] = [];
  const xfPattern = /<xf\b[^>]*>/g;
  const block = cellXfsMatch[1] ?? '';
  for (let m = xfPattern.exec(block); m !== null; m = xfPattern.exec(block)) {
    const idStr = readAttr(m[0], 'numFmtId');
    const id = idStr ? Number.parseInt(idStr, 10) : 0;
    flags.push(Number.isInteger(id) && isExcelDateFormat(id, customFormats));
  }
  return flags;
}

function columnIndexFromRef(ref: string | undefined, fallback: number): number {
  if (!ref) return fallback;
  const letters = /^[A-Za-z]+/.exec(ref)?.[0];
  if (!letters) return fallback;
  let index = 0;
  for (let i = 0; i < letters.length; i += 1) {
    index = index * 26 + (letters.toUpperCase().charCodeAt(i) - 64);
  }
  return index - 1;
}

function parseWorksheetRows(
  sheetXml: string,
  sharedStrings: string[],
  dateStyles: boolean[],
  date1904: boolean,
  deadlineMs: number,
): ImportCell[][] {
  const rows: ImportCell[][] = [];
  let nonEmptyRows = 0;
  const rowPattern = /<row\b[^>]*>([\s\S]*?)<\/row>/g;
  for (let rm = rowPattern.exec(sheetXml); rm !== null; rm = rowPattern.exec(sheetXml)) {
    assertWithinDeadline(deadlineMs);
    const rowBody = rm[1] ?? '';
    const cells: ImportCell[] = [];
    let nextCol = 0;
    const cellPattern = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    for (let cm = cellPattern.exec(rowBody); cm !== null; cm = cellPattern.exec(rowBody)) {
      const attrs = cm[1] ?? '';
      const body = cm[2] ?? '';
      const col = columnIndexFromRef(readAttr(attrs, 'r'), nextCol);
      nextCol = col + 1;
      if (col < 0 || col >= MAX_IMPORT_COLUMNS) continue;
      const cellType = readAttr(attrs, 't') ?? 'n';
      const styleIdxStr = readAttr(attrs, 's');
      const styleIdx = styleIdxStr ? Number.parseInt(styleIdxStr, 10) : -1;
      const hadFormula = /<f(?:\s|>|\/>)/.test(body);

      let value = '';
      let isExcelDate = false;

      if (cellType === 'inlineStr') {
        const tPattern = /<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g;
        let joined = '';
        for (let tm = tPattern.exec(body); tm !== null; tm = tPattern.exec(body)) {
          joined += decodeXmlEntities(tm[1] ?? '');
        }
        value = clampCellText(joined);
      } else {
        const vMatch = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(body);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1] ?? '') : '';
        if (cellType === 's') {
          const idx = Number.parseInt(rawV, 10);
          value = clampCellText(sharedStrings[idx] ?? '');
        } else if (cellType === 'str') {
          value = clampCellText(rawV);
        } else if (cellType === 'b') {
          value = rawV === '1' ? 'TRUE' : rawV === '0' ? 'FALSE' : '';
        } else if (cellType === 'e') {
          value = '';
        } else if (rawV.length > 0) {
          const num = Number(rawV);
          if (styleIdx >= 0 && dateStyles[styleIdx] && Number.isFinite(num)) {
            const iso = excelSerialToIsoDate(num, date1904);
            if (iso) {
              value = iso;
              isExcelDate = true;
            } else {
              value = clampCellText(rawV);
            }
          } else {
            value = clampCellText(rawV);
          }
        }
      }

      while (cells.length < col) cells.push({ value: '' });
      cells[col] = {
        value,
        ...(isExcelDate ? { isExcelDate: true } : {}),
        ...(hadFormula ? { hadFormula: true } : {}),
      };
    }

    const hasData = cells.some((cell) => cell.value.length > 0);
    if (hasData) {
      nonEmptyRows += 1;
      if (nonEmptyRows > MAX_IMPORT_ROWS + 1) {
        throw new CustomerDomainError('IMPORT_FILE_TOO_MANY_ROWS');
      }
    }
    rows.push(cells);
  }
  return rows;
}

export function readXlsxWorkbook(
  bytes: Buffer,
  requestedSheet: string | undefined,
  deadlineMs: number,
): RawSheetGrid {
  const entries = readZipDirectory(bytes, deadlineMs);
  const workbookEntry = entries.get('xl/workbook.xml');
  const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
  if (!workbookEntry || !relsEntry) {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }

  const budget = { remaining: MAX_IMPORT_UNPACKED_BYTES };
  const workbookXml = extractEntryText(bytes, workbookEntry, budget);
  const relsXml = extractEntryText(bytes, relsEntry, budget);
  const { date1904, sheets } = parseWorkbookMeta(workbookXml);
  if (sheets.length === 0) {
    throw new CustomerDomainError('IMPORT_FILE_EMPTY');
  }

  const rels = parseWorkbookRels(relsXml);
  const resolvedSheets = sheets
    .map((sheet) => ({ name: sheet.name, path: rels.get(sheet.relId) }))
    .filter((sheet): sheet is { name: string; path: string } => Boolean(sheet.path && entries.has(sheet.path)));

  if (resolvedSheets.length === 0) {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }

  const chosen = requestedSheet
    ? resolvedSheets.find((sheet) => sheet.name === requestedSheet)
    : resolvedSheets[0];
  if (!chosen) {
    throw new CustomerDomainError('VALIDATION_ERROR');
  }

  const ssEntry = entries.get('xl/sharedStrings.xml');
  const sharedStrings = ssEntry
    ? parseSharedStrings(extractEntryText(bytes, ssEntry, budget), deadlineMs)
    : [];

  const stylesEntry = entries.get('xl/styles.xml');
  const dateStyles = stylesEntry
    ? parseDateStyles(extractEntryText(bytes, stylesEntry, budget))
    : [];

  const sheetEntry = entries.get(chosen.path);
  if (!sheetEntry) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  const sheetXml = extractEntryText(bytes, sheetEntry, budget);
  const rows = parseWorksheetRows(sheetXml, sharedStrings, dateStyles, date1904, deadlineMs);

  return {
    sheetNames: resolvedSheets.map((sheet) => sheet.name),
    selectedSheet: chosen.name,
    rows,
  };
}
