import bidiFactory, { type Bidi } from 'bidi-js';

const bidi = (bidiFactory as unknown as () => Bidi)(); // oxlint-disable-line typescript/no-unsafe-type-assertion -- The package types describe an ES default export, but Node gives its CommonJS function.
const UNPRINTABLE = /[\p{Cc}\p{Cs}]|(?![\u200c\u200d])\p{Cf}/gu;

export function visualRuns(raw: string): string[] {
  const text = raw.replace(UNPRINTABLE, '');
  const { levels, paragraphs } = bidi.getEmbeddingLevels(text, 'auto');
  const runs: { indices: number[]; level: number }[] = [];
  for (const index of bidi.getReorderedIndices(text, { levels, paragraphs })) {
    const level = levels[index] ?? 0;
    const run = runs.at(-1);
    const last = run?.indices.at(-1);
    if (run && last !== undefined && run.level === level && Math.abs(last - index) === 1) run.indices.push(index);
    else runs.push({ indices: [index], level });
  }
  return runs.map(({ indices, level }) => [...indices].sort((left, right) => left - right).map((index) => {
    const character = text.charAt(index);
    return level % 2 === 1 ? bidi.getMirroredCharacter(character) ?? character : character;
  }).join(''));
}

export function wrapText(raw: string, width: number, measure: (text: string) => number): string[] {
  const lines: string[] = [];
  let line = '';
  for (const word of raw.split(/\s+/).filter(Boolean)) {
    const joined = line ? `${line} ${word}` : word;
    if (measure(joined) <= width) {
      line = joined;
      continue;
    }
    if (line) lines.push(line);
    line = '';
    for (const { segment } of new Intl.Segmenter('fr', { granularity: 'grapheme' }).segment(word)) {
      if (line && measure(line + segment) > width) {
        lines.push(line);
        line = '';
      }
      line += segment;
    }
  }
  return line || lines.length === 0 ? [...lines, line] : lines;
}
