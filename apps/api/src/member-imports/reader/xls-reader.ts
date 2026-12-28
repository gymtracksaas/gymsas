import { CustomerDomainError } from '../../customer-domain/errors/customer-domain.error.js';
import { excelSerialToIsoDate, isExcelDateFormat } from './excel-dates.js';
import {
  assertWithinDeadline,
  clampCellText,
  MAX_IMPORT_COLUMNS,
  MAX_IMPORT_ROWS,
  MAX_IMPORT_UNPACKED_BYTES,
  type ImportCell,
  type RawSheetGrid,
} from './import-limits.js';

const END_OF_CHAIN = 0xfffffffe;
const FREE_SECT = 0xffffffff;
const MAX_REGULAR_SECT = 0xfffffffa;

type DirectoryEntry = {
  name: string;
  objectType: number;
  startSector: number;
  streamSize: number;
};

function sectorOffset(sector: number, sectorSize: number): number {
  return (sector + 1) * sectorSize;
}

function readFatChain(
  bytes: Buffer,
  fat: number[],
  startSector: number,
  sectorSize: number,
  expectedSize: number,
  deadlineMs: number,
): Buffer {
  if (expectedSize > MAX_IMPORT_UNPACKED_BYTES) {
    throw new CustomerDomainError('IMPORT_FILE_UNPACKED_TOO_LARGE');
  }
  const visited = new Set<number>();
  const chunks: Buffer[] = [];
  let total = 0;
  let current = startSector;

  while (current !== END_OF_CHAIN && current !== FREE_SECT) {
    assertWithinDeadline(deadlineMs);
    if (current > MAX_REGULAR_SECT || current >= fat.length || visited.has(current)) {
      throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    }
    visited.add(current);
    const start = sectorOffset(current, sectorSize);
    const end = start + sectorSize;
    if (start < 0 || end > bytes.length) {
      throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    }
    total += sectorSize;
    if (total > MAX_IMPORT_UNPACKED_BYTES + sectorSize) {
      throw new CustomerDomainError('IMPORT_FILE_UNPACKED_TOO_LARGE');
    }
    chunks.push(bytes.subarray(start, end));
    current = fat[current] ?? END_OF_CHAIN;
  }

  const combined = Buffer.concat(chunks, total);
  return expectedSize > 0 && expectedSize < combined.length
    ? combined.subarray(0, expectedSize)
    : combined;
}

function readMiniChain(
  miniStream: Buffer,
  miniFat: number[],
  startSector: number,
  miniSectorSize: number,
  streamSize: number,
  deadlineMs: number,
): Buffer {
  if (streamSize > MAX_IMPORT_UNPACKED_BYTES) {
    throw new CustomerDomainError('IMPORT_FILE_UNPACKED_TOO_LARGE');
  }
  const visited = new Set<number>();
  const chunks: Buffer[] = [];
  let total = 0;
  let current = startSector;

  while (current !== END_OF_CHAIN && current !== FREE_SECT && total < streamSize) {
    assertWithinDeadline(deadlineMs);
    if (current > MAX_REGULAR_SECT || current >= miniFat.length || visited.has(current)) {
      throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    }
    visited.add(current);
    const start = current * miniSectorSize;
    const end = start + miniSectorSize;
    if (end > miniStream.length) {
      throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    }
    chunks.push(miniStream.subarray(start, end));
    total += miniSectorSize;
    current = miniFat[current] ?? END_OF_CHAIN;
  }
  const combined = Buffer.concat(chunks, total);
  return streamSize < combined.length ? combined.subarray(0, streamSize) : combined;
}

function extractWorkbookStream(bytes: Buffer, deadlineMs: number): Buffer {
  if (bytes.length < 512) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  const sectorShift = bytes.readUInt16LE(30);
  const miniSectorShift = bytes.readUInt16LE(32);
  if (sectorShift !== 9 && sectorShift !== 12) {
    throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
  }
  const sectorSize = 1 << sectorShift;
  const miniSectorSize = 1 << miniSectorShift;
  const firstDirSector = bytes.readUInt32LE(48);
  const miniStreamCutoff = bytes.readUInt32LE(56);
  const firstMiniFatSector = bytes.readUInt32LE(60);
  const firstDifatSector = bytes.readUInt32LE(68);
  const numDifatSectors = bytes.readUInt32LE(72);

  const difat: number[] = [];
  for (let i = 0; i < 109; i += 1) {
    const sect = bytes.readUInt32LE(76 + i * 4);
    if (sect <= MAX_REGULAR_SECT) difat.push(sect);
  }
  let difatSect = firstDifatSector;
  const seenDifat = new Set<number>();
  for (let i = 0; i < numDifatSectors && difatSect <= MAX_REGULAR_SECT; i += 1) {
    assertWithinDeadline(deadlineMs);
    if (seenDifat.has(difatSect)) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    seenDifat.add(difatSect);
    const base = sectorOffset(difatSect, sectorSize);
    if (base + sectorSize > bytes.length) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    const entriesPerSector = sectorSize / 4 - 1;
    for (let j = 0; j < entriesPerSector; j += 1) {
      const sect = bytes.readUInt32LE(base + j * 4);
      if (sect <= MAX_REGULAR_SECT) difat.push(sect);
    }
    difatSect = bytes.readUInt32LE(base + entriesPerSector * 4);
  }

  const fat: number[] = [];
  for (const fatSector of difat) {
    assertWithinDeadline(deadlineMs);
    const base = sectorOffset(fatSector, sectorSize);
    if (base + sectorSize > bytes.length) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    for (let j = 0; j < sectorSize; j += 4) {
      fat.push(bytes.readUInt32LE(base + j));
    }
  }

  const dirStream = readFatChain(bytes, fat, firstDirSector, sectorSize, 0, deadlineMs);
  const entries: DirectoryEntry[] = [];
  for (let offset = 0; offset + 128 <= dirStream.length; offset += 128) {
    const nameLen = dirStream.readUInt16LE(offset + 64);
    const objectType = dirStream[offset + 66] ?? 0;
    if (objectType === 0) continue;
    const clampedLen = Math.min(Math.max(nameLen, 2), 64) - 2;
    const name = dirStream.subarray(offset, offset + clampedLen).toString('utf16le');
    const startSector = dirStream.readUInt32LE(offset + 116);
    const streamSize = dirStream.readUInt32LE(offset + 120);
    entries.push({ name, objectType, startSector, streamSize });
  }

  if (entries.some((entry) => entry.name === 'EncryptedPackage' || entry.name === 'EncryptionInfo')) {
    throw new CustomerDomainError('IMPORT_FILE_PASSWORD_PROTECTED');
  }

  const wbEntry = entries.find(
    (entry) => entry.objectType === 2 && (entry.name.toLowerCase() === 'workbook' || entry.name.toLowerCase() === 'book'),
  );
  if (!wbEntry) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');

  if (wbEntry.streamSize < miniStreamCutoff && firstMiniFatSector <= MAX_REGULAR_SECT) {
    const rootEntry = entries.find((entry) => entry.objectType === 5);
    if (!rootEntry) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    const miniStream = readFatChain(bytes, fat, rootEntry.startSector, sectorSize, rootEntry.streamSize, deadlineMs);
    const miniFatBytes = readFatChain(bytes, fat, firstMiniFatSector, sectorSize, 0, deadlineMs);
    const miniFat: number[] = [];
    for (let j = 0; j + 4 <= miniFatBytes.length; j += 4) {
      miniFat.push(miniFatBytes.readUInt32LE(j));
    }
    return readMiniChain(miniStream, miniFat, wbEntry.startSector, miniSectorSize, wbEntry.streamSize, deadlineMs);
  }

  return readFatChain(bytes, fat, wbEntry.startSector, sectorSize, wbEntry.streamSize, deadlineMs);
}

function readBiff8String(buf: Buffer, offset: number, lengthBytes: 1 | 2): { text: string; nextOffset: number } {
  if (offset + lengthBytes + 1 > buf.length) return { text: '', nextOffset: buf.length };
  const charCount = lengthBytes === 1 ? (buf[offset] ?? 0) : buf.readUInt16LE(offset);
  let pos = offset + lengthBytes;
  const flags = buf[pos] ?? 0;
  pos += 1;
  const isUtf16 = (flags & 0x01) !== 0;
  const hasExt = (flags & 0x04) !== 0;
  const hasRich = (flags & 0x08) !== 0;
  const richRuns = hasRich && pos + 2 <= buf.length ? buf.readUInt16LE(pos) : 0;
  if (hasRich) pos += 2;
  const extSize = hasExt && pos + 4 <= buf.length ? buf.readUInt32LE(pos) : 0;
  if (hasExt) pos += 4;
  const byteLen = isUtf16 ? charCount * 2 : charCount;
  const end = Math.min(pos + byteLen, buf.length);
  const text = isUtf16
    ? buf.subarray(pos, end).toString('utf16le')
    : buf.subarray(pos, end).toString('latin1');
  const nextOffset = Math.min(end + richRuns * 4 + extSize, buf.length);
  return { text, nextOffset };
}

function parseSstChunks(chunks: Buffer[], deadlineMs: number): string[] {
  if (chunks.length === 0 || (chunks[0]?.length ?? 0) < 8) return [];
  const firstChunk = chunks[0];
  if (!firstChunk || firstChunk.length < 8) return [];
  const totalUnique = firstChunk.readUInt32LE(4);
  const strings: string[] = [];
  let chunkIdx = 0;
  let pos = 8;

  const ensureBytes = (count: number): boolean => {
    while (chunkIdx < chunks.length && pos >= (chunks[chunkIdx]?.length ?? 0)) {
      chunkIdx += 1;
      pos = 0;
    }
    return chunkIdx < chunks.length && pos + count <= (chunks[chunkIdx]?.length ?? 0);
  };

  const skipBytes = (count: number) => {
    let remaining = count;
    while (remaining > 0 && chunkIdx < chunks.length) {
      const avail = (chunks[chunkIdx]?.length ?? 0) - pos;
      if (avail <= remaining) {
        remaining -= avail;
        chunkIdx += 1;
        pos = 0;
      } else {
        pos += remaining;
        remaining = 0;
      }
    }
  };

  for (let s = 0; s < totalUnique && chunkIdx < chunks.length; s += 1) {
    if ((s & 1023) === 0) assertWithinDeadline(deadlineMs);
    if (!ensureBytes(3)) break;
    const chunk = chunks[chunkIdx];
    if (!chunk) break;
    const charCount = chunk.readUInt16LE(pos);
    const flags = chunk[pos + 2] ?? 0;
    pos += 3;
    let isUtf16 = (flags & 0x01) !== 0;
    const hasExt = (flags & 0x04) !== 0;
    const hasRich = (flags & 0x08) !== 0;
    let richRuns = 0;
    let extSize = 0;
    if (hasRich && ensureBytes(2)) {
      richRuns = chunks[chunkIdx]?.readUInt16LE(pos) ?? 0;
      pos += 2;
    }
    if (hasExt && ensureBytes(4)) {
      extSize = chunks[chunkIdx]?.readUInt32LE(pos) ?? 0;
      pos += 4;
    }

    let remainingChars = charCount;
    let text = '';
    while (remainingChars > 0 && chunkIdx < chunks.length) {
      const cur = chunks[chunkIdx];
      if (!cur) break;
      if (pos >= cur.length) {
        chunkIdx += 1;
        pos = 0;
        if (chunkIdx >= chunks.length) break;
        const contFlags = chunks[chunkIdx]?.[0] ?? 0;
        isUtf16 = (contFlags & 0x01) !== 0;
        pos = 1;
        continue;
      }
      const bytesPerChar = isUtf16 ? 2 : 1;
      const availChars = Math.floor((cur.length - pos) / bytesPerChar);
      if (availChars <= 0) {
        chunkIdx += 1;
        pos = 0;
        continue;
      }
      const take = Math.min(remainingChars, availChars);
      const slice = cur.subarray(pos, pos + take * bytesPerChar);
      text += isUtf16 ? slice.toString('utf16le') : slice.toString('latin1');
      pos += take * bytesPerChar;
      remainingChars -= take;
    }
    if (richRuns > 0) skipBytes(richRuns * 4);
    if (extSize > 0) skipBytes(extSize);
    strings.push(text);
  }
  return strings;
}

function decodeRk(rk: number): number {
  const div100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let value: number;
  if (isInt) {
    value = rk >> 2;
  } else {
    const tmp = Buffer.alloc(8);
    tmp.writeUInt32LE(rk & 0xfffffffc, 4);
    value = tmp.readDoubleLE(0);
  }
  return div100 ? value / 100 : value;
}

function formatNumericCell(num: number, xfIdx: number, dateStyles: boolean[], date1904: boolean): ImportCell {
  if (xfIdx >= 0 && dateStyles[xfIdx]) {
    const iso = excelSerialToIsoDate(num, date1904);
    if (iso) return { value: iso, isExcelDate: true };
  }
  return { value: clampCellText(String(num)) };
}

export function readXlsWorkbook(
  bytes: Buffer,
  requestedSheet: string | undefined,
  deadlineMs: number,
): RawSheetGrid {
  const stream = extractWorkbookStream(bytes, deadlineMs);
  let date1904 = false;
  const customFormats = new Map<number, string>();
  const xfNumFmtIds: number[] = [];
  const sheets: Array<{ name: string; offset: number }> = [];
  const sstChunks: Buffer[] = [];
  let collectingSst = false;

  let pos = 0;
  while (pos + 4 <= stream.length) {
    assertWithinDeadline(deadlineMs);
    const recType = stream.readUInt16LE(pos);
    const recLen = stream.readUInt16LE(pos + 2);
    const dataStart = pos + 4;
    const dataEnd = dataStart + recLen;
    if (dataEnd > stream.length) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    const data = stream.subarray(dataStart, dataEnd);
    pos = dataEnd;

    if (recType === 0x003c && collectingSst) {
      sstChunks.push(data);
      continue;
    }
    collectingSst = false;

    if (recType === 0x002f) {
      throw new CustomerDomainError('IMPORT_FILE_PASSWORD_PROTECTED');
    } else if (recType === 0x0022 && recLen >= 2) {
      date1904 = data.readUInt16LE(0) === 1;
    } else if (recType === 0x041e && recLen >= 5) {
      const fmtId = data.readUInt16LE(0);
      const { text } = readBiff8String(data, 2, 2);
      customFormats.set(fmtId, text);
    } else if (recType === 0x00e0 && recLen >= 4) {
      xfNumFmtIds.push(data.readUInt16LE(2));
    } else if (recType === 0x0085 && recLen >= 8) {
      const sheetOffset = data.readUInt32LE(0);
      const sheetType = data[5] ?? 0;
      if (sheetType === 0x00) {
        const { text } = readBiff8String(data, 6, 1);
        if (text) sheets.push({ name: text, offset: sheetOffset });
      }
    } else if (recType === 0x00fc) {
      sstChunks.push(data);
      collectingSst = true;
    } else if (recType === 0x000a) {
      break;
    }
  }

  if (sheets.length === 0) {
    throw new CustomerDomainError('IMPORT_FILE_EMPTY');
  }
  const chosen = requestedSheet
    ? sheets.find((sheet) => sheet.name === requestedSheet)
    : sheets[0];
  if (!chosen) {
    throw new CustomerDomainError('VALIDATION_ERROR');
  }

  const sharedStrings = parseSstChunks(sstChunks, deadlineMs);
  const dateStyles = xfNumFmtIds.map((fmtId) => isExcelDateFormat(fmtId, customFormats));

  const rowMap = new Map<number, ImportCell[]>();
  let maxRowIndex = -1;
  let pendingFormulaPos: { row: number; col: number } | null = null;

  const setCell = (rowIdx: number, colIdx: number, cell: ImportCell) => {
    if (colIdx < 0 || colIdx >= MAX_IMPORT_COLUMNS) return;
    let row = rowMap.get(rowIdx);
    if (!row) {
      if (rowMap.size > MAX_IMPORT_ROWS + 200) {
        throw new CustomerDomainError('IMPORT_FILE_TOO_MANY_ROWS');
      }
      row = [];
      rowMap.set(rowIdx, row);
    }
    while (row.length < colIdx) row.push({ value: '' });
    row[colIdx] = cell;
    if (rowIdx > maxRowIndex) maxRowIndex = rowIdx;
  };

  let sheetPos = chosen.offset;
  while (sheetPos + 4 <= stream.length) {
    assertWithinDeadline(deadlineMs);
    const recType = stream.readUInt16LE(sheetPos);
    const recLen = stream.readUInt16LE(sheetPos + 2);
    const dataStart = sheetPos + 4;
    const dataEnd = dataStart + recLen;
    if (dataEnd > stream.length) throw new CustomerDomainError('IMPORT_FILE_DAMAGED');
    const data = stream.subarray(dataStart, dataEnd);
    sheetPos = dataEnd;

    if (recType === 0x0207 && pendingFormulaPos) {
      const { text } = readBiff8String(data, 0, 2);
      setCell(pendingFormulaPos.row, pendingFormulaPos.col, {
        value: clampCellText(text),
        hadFormula: true,
      });
      pendingFormulaPos = null;
      continue;
    }
    pendingFormulaPos = null;

    if (recType === 0x00fd && recLen >= 10) {
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const sstIdx = data.readUInt32LE(6);
      setCell(row, col, { value: clampCellText(sharedStrings[sstIdx] ?? '') });
    } else if (recType === 0x0204 && recLen >= 9) {
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const { text } = readBiff8String(data, 6, 2);
      setCell(row, col, { value: clampCellText(text) });
    } else if (recType === 0x0203 && recLen >= 14) {
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const xf = data.readUInt16LE(4);
      const num = data.readDoubleLE(6);
      setCell(row, col, formatNumericCell(num, xf, dateStyles, date1904));
    } else if (recType === 0x027e && recLen >= 10) {
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const xf = data.readUInt16LE(4);
      const num = decodeRk(data.readUInt32LE(6));
      setCell(row, col, formatNumericCell(num, xf, dateStyles, date1904));
    } else if (recType === 0x00bd && recLen >= 12) {
      const row = data.readUInt16LE(0);
      const firstCol = data.readUInt16LE(2);
      const lastCol = data.readUInt16LE(recLen - 2);
      for (let col = firstCol, off = 4; col <= lastCol && off + 6 <= recLen - 2; col += 1, off += 6) {
        const xf = data.readUInt16LE(off);
        const num = decodeRk(data.readUInt32LE(off + 2));
        setCell(row, col, formatNumericCell(num, xf, dateStyles, date1904));
      }
    } else if (recType === 0x0205 && recLen >= 8) {
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const val = data[6] ?? 0;
      const isErr = (data[7] ?? 0) === 1;
      setCell(row, col, { value: isErr ? '' : val === 1 ? 'TRUE' : 'FALSE' });
    } else if (recType === 0x0006 && recLen >= 14) {
      const row = data.readUInt16LE(0);
      const col = data.readUInt16LE(2);
      const xf = data.readUInt16LE(4);
      const marker = data.readUInt16LE(12);
      if (marker === 0xffff) {
        const kind = data[6] ?? 3;
        if (kind === 0) {
          pendingFormulaPos = { row, col };
          setCell(row, col, { value: '', hadFormula: true });
        } else if (kind === 1) {
          setCell(row, col, { value: (data[8] ?? 0) === 1 ? 'TRUE' : 'FALSE', hadFormula: true });
        } else {
          setCell(row, col, { value: '', hadFormula: true });
        }
      } else {
        const num = data.readDoubleLE(6);
        const formatted = formatNumericCell(num, xf, dateStyles, date1904);
        setCell(row, col, { ...formatted, hadFormula: true });
      }
    } else if (recType === 0x000a) {
      break;
    }
  }

  const rows: ImportCell[][] = [];
  let nonEmptyRows = 0;
  for (let r = 0; r <= maxRowIndex; r += 1) {
    const row = rowMap.get(r) ?? [];
    if (row.some((cell) => cell.value.length > 0)) {
      nonEmptyRows += 1;
      if (nonEmptyRows > MAX_IMPORT_ROWS + 1) {
        throw new CustomerDomainError('IMPORT_FILE_TOO_MANY_ROWS');
      }
    }
    rows.push(row);
  }

  return {
    sheetNames: sheets.map((sheet) => sheet.name),
    selectedSheet: chosen.name,
    rows,
  };
}
