const BUILTIN_DATE_FORMAT_IDS = new Set([
  14, 15, 16, 17, 18, 19, 20, 21, 22,
  27, 28, 29, 30, 31, 32, 33, 34, 35, 36,
  45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58,
]);

function isDateFormatCode(formatCode: string): boolean {
  const stripped = formatCode
    .replace(/"[^"]*"/g, '')
    .replace(/\\./g, '')
    .replace(/\[[^\]]*\]/g, '')
    .toLowerCase();
  if (!stripped) return false;
  return /(?:yyyy|yy|dd|mm|jj|aaaa)/.test(stripped) && !/[#0?]/.test(stripped);
}

export function isExcelDateFormat(
  numFmtId: number,
  customFormats: ReadonlyMap<number, string>,
): boolean {
  if (BUILTIN_DATE_FORMAT_IDS.has(numFmtId)) return true;
  const custom = customFormats.get(numFmtId);
  return custom !== undefined && isDateFormatCode(custom);
}

export function excelSerialToIsoDate(serial: number, date1904 = false): string | null {
  if (!Number.isFinite(serial)) return null;
  const wholeDays = Math.floor(serial);
  if (wholeDays < 1 || wholeDays > 2_958_465) return null;
  let epochUtcMs: number;
  let adjustedDays = wholeDays;
  if (date1904) {
    epochUtcMs = Date.UTC(1904, 0, 1);
  } else {
    if (wholeDays === 60) return null;
    epochUtcMs = Date.UTC(1899, 11, 31);
    if (wholeDays > 60) adjustedDays -= 1;
  }
  const date = new Date(epochUtcMs + adjustedDays * 86_400_000);
  if (!Number.isFinite(date.getTime())) return null;
  const year = date.getUTCFullYear();
  if (year < 1900 || year > 9999) return null;
  return date.toISOString().slice(0, 10);
}
