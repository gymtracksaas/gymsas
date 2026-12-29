const FORMULA_GUARD_PATTERN = /^[\s\p{Cf}]*[=+\-@\t\r\n\uff1d\uff0b\uff0d\uff20]/u;

export function needsFormulaGuard(value: string): boolean {
  return FORMULA_GUARD_PATTERN.test(value);
}

export function csvCell(value: string): string {
  const safe = needsFormulaGuard(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function csvLine(values: readonly string[]): string {
  return values.map(csvCell).join(';') + '\r\n';
}
