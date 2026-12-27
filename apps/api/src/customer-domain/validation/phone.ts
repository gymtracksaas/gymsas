export function normalizePhone(value: string): string | null {
  const text = value.trim().replace(/[ \u00a0\u202f.-]/g, '');
  const compact = text.replace(/[()]/g, '');
  if (!/^\+?[0-9]+$/.test(compact) || /^00[5-7][0-9]{8}$/.test(compact)) return null;
  const number = compact.replace(/^00/, '+').replace(/^\+(3[123]|4[149])0/, '+$1');
  const moroccan = /^(?:\+?2120?|0)?([5-7][0-9]{8})$/.exec(number);
  if (moroccan) return `+212${moroccan[1]}`;
  if (text.includes('(0)') && !/^\+(?:3[123]|4[149])/.test(number)) return null;
  return /^\+(?!212|(?:3[123]|4[149])0)[1-9][0-9]{7,14}$/.test(number) ? number : null;
}
