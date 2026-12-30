import { describe, expect, it } from 'vitest';
import { csvCell, csvLine } from './csv-cell.js';

describe('CSV cells', () => {
  it.each(['=1+1', '+212600000001', '-1', '@SUM(A1)', '\t=1', ' =1', '-1,00+A1', '-1,00\n=A1', '-1,000', '\u200B=1', '＝1'])('makes %j safe for Excel', (value) => {
    expect(csvCell(value)).toBe(`"'${value}"`);
  });

  it.each(['Sara', 'سارة', '250,00', '-250,00', '2026-12-29', ''])('keeps %j', (value) => {
    expect(csvCell(value)).toBe(`"${value}"`);
  });

  it('quotes separators, quotes and line breaks', () => {
    expect(csvLine(['a;b', 'dit "Karim"', 'deux\nlignes'])).toBe('"a;b";"dit ""Karim""";"deux\nlignes"\r\n');
  });
});
