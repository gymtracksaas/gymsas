import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

interface PlaywrightResult {
  duration?: number;
}

interface PlaywrightTest {
  results?: PlaywrightResult[];
}

interface PlaywrightSpec {
  file?: string;
  tests?: PlaywrightTest[];
}

interface PlaywrightSuite {
  file?: string;
  specs?: PlaywrightSpec[];
  suites?: PlaywrightSuite[];
}

interface PlaywrightReport {
  suites?: PlaywrightSuite[];
}

interface VitestFileResult {
  name?: string;
  startTime?: number;
  endTime?: number;
}

interface VitestReport {
  testResults?: VitestFileResult[];
}

const MIN_WEIGHT_SECONDS = 0.5;

function normalizePath(filePath: string, rootDir: string): string {
  const rel = filePath.startsWith(rootDir) ? relative(rootDir, filePath) : filePath;
  return rel.split(sep).join('/').replace(/^\.\//, '');
}

function collectPlaywrightDurations(
  suites: PlaywrightSuite[],
  totals: Map<string, number>,
  rootDir: string,
  inheritedFile?: string,
): void {
  for (const suite of suites) {
    const suiteFile = suite.file || inheritedFile;
    for (const spec of suite.specs ?? []) {
      const file = spec.file || suiteFile;
      if (!file) continue;
      const key = normalizePath(file.startsWith('tests/') ? file : `tests/e2e/${file}`, rootDir);
      let ms = 0;
      for (const testItem of spec.tests ?? []) {
        for (const result of testItem.results ?? []) {
          if (typeof result.duration === 'number') ms += result.duration;
        }
      }
      totals.set(key, (totals.get(key) ?? 0) + ms);
    }
    if (suite.suites?.length) {
      collectPlaywrightDurations(suite.suites, totals, rootDir, suiteFile);
    }
  }
}

export function extractWeights(report: PlaywrightReport & VitestReport, rootDir: string): Record<string, number> {
  const totalsMs = new Map<string, number>();

  if (Array.isArray(report.suites)) {
    collectPlaywrightDurations(report.suites, totalsMs, rootDir);
  }
  if (Array.isArray(report.testResults)) {
    for (const fileResult of report.testResults) {
      if (!fileResult.name || typeof fileResult.startTime !== 'number' || typeof fileResult.endTime !== 'number') {
        continue;
      }
      const key = normalizePath(fileResult.name, rootDir);
      const ms = Math.max(0, fileResult.endTime - fileResult.startTime);
      totalsMs.set(key, (totalsMs.get(key) ?? 0) + ms);
    }
  }

  const sorted: Record<string, number> = {};
  for (const [file, ms] of [...totalsMs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const seconds = Math.round((ms / 1000) * 100) / 100;
    if (seconds >= MIN_WEIGHT_SECONDS) {
      sorted[file] = seconds;
    }
  }
  return sorted;
}

function main(): void {
  const rootDir = resolve(import.meta.dirname, '..');
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      input: { type: 'string', multiple: true, default: [] },
      output: { type: 'string', default: 'shardWeights.json' },
      runner: { type: 'string', default: 'vitest' },
    },
  });

  const combined: Record<string, number> = {};

  if (values.input.length > 0) {
    for (const inputPath of values.input) {
      const raw = JSON.parse(readFileSync(resolve(rootDir, inputPath), 'utf8')) as PlaywrightReport & VitestReport;
      Object.assign(combined, extractWeights(raw, rootDir));
    }
  } else if (values.runner === 'playwright') {
    const stdout = execFileSync('pnpm', ['exec', 'playwright', 'test', '--reporter=json'], {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    Object.assign(combined, extractWeights(JSON.parse(stdout) as PlaywrightReport & VitestReport, rootDir));
  } else {
    const stdout = execFileSync('pnpm', ['--filter', 'api', 'exec', 'vitest', 'run', '--reporter=json'], {
      cwd: rootDir,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    Object.assign(combined, extractWeights(JSON.parse(stdout) as PlaywrightReport & VitestReport, rootDir));
  }

  const sorted: Record<string, number> = {};
  for (const key of Object.keys(combined).sort((a, b) => a.localeCompare(b))) {
    sorted[key] = combined[key];
  }

  const outFile = resolve(rootDir, values.output);
  writeFileSync(outFile, `${JSON.stringify(sorted, null, 2)}\n`);
  console.log(`Wrote ${Object.keys(sorted).length} shard weight(s) to ${values.output}`);
}

main();
