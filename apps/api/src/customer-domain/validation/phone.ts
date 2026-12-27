export function normalizePhone(value: string): string | null {
  const text = value.trim().replace(/[ \u00a0\u202f.-]/g, '');
  const international = /^\(?(?:\+|00)/.test(text);
  const compact = (international
    ? text.replace(/^(\(?(?:\+|00)[1-9][0-9]{0,2}\)?)\(0\)/, '$1')
    : text).replace(/[()]/g, '');
  if (!/^\+?[0-9]+$/.test(compact) || /^00[5-7][0-9]{8}$/.test(compact)) return null;
  const number = compact.replace(/^00/, '+');
  const moroccan = /^(?:\+?2120?|0)?([5-7][0-9]{8})$/.exec(number);
  if (moroccan) return `+212${moroccan[1]}`;
  return /^\+(?!212)[1-9][0-9]{7,14}$/.test(number) ? number : null;
}
