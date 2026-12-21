import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';

import type { CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

type Admin = CustomerPostgresHarness['admin'];

const root = fileURLToPath(new URL('../../../..', import.meta.url));

function git(...args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

function cgroup(name: string): string | null {
  try {
    return readFileSync(`/sys/fs/cgroup/${name}`, 'utf8').trim();
  } catch {
    return null;
  }
}

export function isDependencyPath(path: string): boolean {
  return path.replace(/^"|"$/g, '').split('/').includes('node_modules');
}

export function filterDependencyStatusLines(lines: readonly string[]): string[] {
  return lines.filter((line) => {
    if (line.length < 4) return true;
    return !line.slice(3).split(' -> ').some(isDependencyPath);
  });
}

export function filterDependencyPaths(paths: readonly string[]): string[] {
  return paths.filter((path) => !isDependencyPath(path));
}

export function sourceProvenance() {
  const head = git('rev-parse', 'HEAD')?.trim() ?? null;
  const status = filterDependencyStatusLines(
    git('status', '--porcelain')?.split('\n').filter(Boolean) ?? [],
  );
  const hash = createHash('sha256');
  hash.update(git('diff', 'HEAD') ?? '');
  const untracked = filterDependencyPaths(
    git('ls-files', '-o', '--exclude-standard')?.split('\n').filter(Boolean).sort() ?? [],
  );
  for (const file of untracked) {
    hash.update(`${file}:${git('hash-object', file)?.trim() ?? ''}\n`);
  }
  return {
    git_head: head,
    git_branch: git('rev-parse', '--abbrev-ref', 'HEAD')?.trim() ?? null,
    working_tree_dirty: status.length > 0,
    changed_paths: status.length,
    source_fingerprint: hash.digest('hex').slice(0, 16),
  };
}

export async function siteClock(admin: Admin) {
  const rows = await admin<{ timezone: string; local_date: string }[]>`
    SELECT DISTINCT timezone, to_char(now() AT TIME ZONE timezone, 'YYYY-MM-DD') AS local_date FROM app.sites ORDER BY timezone`;
  return { utc: new Date().toISOString(), site_local_dates: Object.fromEntries(rows.map((row) => [row.timezone, row.local_date])) };
}

export async function runProvenance(admin: Admin, effective: object) {
  const [server] = await admin<{ version: string }[]>`SHOW server_version`.then((rows) => rows.map((row) => ({ version: String((row as unknown as Record<string, string>).server_version) })));
  return {
    generated_at: new Date().toISOString(),
    ...sourceProvenance(),
    node: process.version,
    postgres_version: server?.version ?? null,
    runtime_pool_size: 4,
    host_resources: {
      cpus: cpus().length,
      total_memory_mib: Math.round(totalmem() / (1024 * 1024)),
      cgroup_cpu_max: cgroup('cpu.max'),
      cgroup_memory_max: cgroup('memory.max'),
    },
    effective_configuration: effective,
  };
}

export function clockCrossings(start: { site_local_dates: Record<string, string> }, end: { site_local_dates: Record<string, string> }): string[] {
  return Object.entries(start.site_local_dates)
    .filter(([timezone, date]) => end.site_local_dates[timezone] !== date)
    .map(([timezone, date]) => `site-local date changed in ${timezone} from ${date} to ${end.site_local_dates[timezone] ?? 'missing'} during the run`);
}

export function extraSqlFingerprint(path: string | undefined): string | null {
  return path ? createHash('sha256').update(readFileSync(path)).digest('hex').slice(0, 16) : null;
}
