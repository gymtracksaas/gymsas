import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadavg } from 'node:os';

export function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

export function percentile(sorted: number[], quantile: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1);
  return roundMs(sorted[Math.max(0, index)]);
}

export function summary(values: number[]) {
  if (values.length === 0) return { samples: 0, p50_ms: null, p95_ms: null, max_ms: null };
  const sorted = [...values].sort((left, right) => left - right);
  return {
    samples: sorted.length,
    p50_ms: percentile(sorted, 0.5),
    p95_ms: percentile(sorted, 0.95),
    max_ms: roundMs(sorted[sorted.length - 1]),
  };
}

export function deterministicId(seed: string): string {
  const hex = createHash('md5').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

export function compactPlan(entry: string): string {
  const lines = entry.split('\n');
  const start = lines.findIndex((line) => line.includes('(cost='));
  const kept: string[] = [lines[0] ?? ''];
  let skipAbove = -1;
  let rootKept = false;
  for (const line of lines.slice(Math.max(start, 0))) {
    const indent = line.length - line.trimStart().length;
    if (skipAbove >= 0 && indent > skipAbove) {
      if (!rootKept && line.includes('(cost=')) {
        kept.push(`${line.slice(0, 260)}`);
        rootKept = true;
      } else if (rootKept && /^\s*Buffers:/.test(line) && !kept.at(-1)?.includes('Buffers:')) {
        kept.push(line);
      }
      continue;
    }
    skipAbove = -1;
    rootKept = false;
    if (/^\s*(SubPlan|InitPlan) \d+/.test(line)) {
      skipAbove = indent;
      kept.push(line);
      continue;
    }
    kept.push(line.length > 300 ? `${line.slice(0, 300)}…` : line);
  }
  return kept.join('\n');
}

export function hostState() {
  let pressure: string | null = null;
  try {
    pressure = readFileSync('/proc/pressure/cpu', 'utf8').trim().split('\n')[0] ?? null;
  } catch {
    pressure = null;
  }
  return { load_average: loadavg().map((value) => roundMs(value)), cpu_pressure: pressure };
}
