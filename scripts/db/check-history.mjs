import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const MIGRATION_NAME = /^\d{14}_[a-z0-9_]+\.sql$/;
const CATALOG_NAME = /^scripts\/db\/catalogs\/\d{14}\.json$/;
const VERSION = /^(\d{14})_/;
const GIT_FILE_MAX_BYTES = 64 * 1024 * 1024;

const readGitFile = (ref, path) => runTrustedProcess('git', ['show', `${ref}:${path}`], { maxBuffer: GIT_FILE_MAX_BYTES });

export const migrationVersion = (name) => VERSION.exec(name)?.[1] ?? null;

export const orderedVersions = (names) => [...new Set(names.map(migrationVersion))].sort(
  (a, b) => Number(String(a) > String(b)) - Number(String(a) < String(b)),
);

export function assertTargetOrdering(targetMigrations, headMigrations) {
  const targetByVersion = new Map(targetMigrations.map(entry => [migrationVersion(entry.name), entry]));
  const headByVersion = new Map();
  for (const entry of headMigrations) {
    const version = migrationVersion(entry.name);
    if (headByVersion.has(version)) {
      throw new Error(`Duplicate migration timestamp on branch: version ${version} appears in both ${headByVersion.get(version).name} and ${entry.name}. Renumber the duplicate migration.`);
    }
    headByVersion.set(version, entry);
  }
  const latestTarget = orderedVersions(targetMigrations.map(entry => entry.name)).at(-1);
  for (const [version, head] of headByVersion) {
    const target = targetByVersion.get(version);
    if (target) {
      if (target.name !== head.name || !target.bytes.equals(head.bytes)) {
        throw new Error(`Migration timestamp collision with target branch: version ${version} exists on both branches with different filename or bytes (target: ${target.name}, branch: ${head.name}). Rebase and renumber your unapplied migration.`);
      }
      continue;
    }
    if (latestTarget && version <= latestTarget) {
      throw new Error(`Out-of-order migration timestamp: ${head.name} (version ${version}) is not newer than the target branch's latest migration ${latestTarget}. Rebase and renumber your unapplied migration with a timestamp strictly greater than ${latestTarget}.`);
    }
  }
}

export function validateHistory({ historicalCatalogs, historicalMigrations, targetMigrations, headMigrations }) {
  for (const { path, base, head } of historicalCatalogs) {
    if (!CATALOG_NAME.test(path)) throw new Error('Invalid historical catalog path.');
    if (!base.equals(head)) throw new Error(`Historical catalog changed: ${path}`);
  }
  for (const { name, base, head } of historicalMigrations) {
    if (!MIGRATION_NAME.test(name)) throw new Error('Invalid historical migration filename.');
    if (!base.equals(head)) throw new Error(`Historical migration changed: ${name}`);
  }
  for (const { name } of [...targetMigrations, ...headMigrations]) {
    if (!MIGRATION_NAME.test(name)) throw new Error('Invalid migration filename.');
  }
  assertTargetOrdering(targetMigrations, headMigrations);
}

function collect(base, target) {
  const catalogPaths = runTrustedProcess('git', ['ls-tree', '-r', '--name-only', base, 'scripts/db/catalogs'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
  const historicalCatalogs = catalogPaths.map(path => ({
    path,
    base: readGitFile(base, path),
    head: readFileSync(path),
  }));
  const baseNames = runTrustedProcess('git', ['ls-tree', '--name-only', `${base}:supabase/migrations`], { encoding: 'utf8' }).trim().split('\n').filter(name => name.endsWith('.sql'));
  const historicalMigrations = baseNames.map(name => ({
    name,
    base: readGitFile(base, `supabase/migrations/${name}`),
    head: readFileSync(join('supabase/migrations', name)),
  }));
  const targetNames = runTrustedProcess('git', ['ls-tree', '--name-only', `${target}:supabase/migrations`], { encoding: 'utf8' }).trim().split('\n').filter(name => name.endsWith('.sql'));
  const targetMigrations = targetNames.map(name => ({
    name,
    bytes: readGitFile(target, `supabase/migrations/${name}`),
  }));
  const headNames = readdirSync('supabase/migrations').filter(name => name.endsWith('.sql'));
  const headMigrations = headNames.map(name => ({
    name,
    bytes: readFileSync(join('supabase/migrations', name)),
  }));
  return { historicalCatalogs, historicalMigrations, targetMigrations, headMigrations };
}

export function checkHistory(branches, prefetched = false) {
  for (const branch of [...new Set(branches)]) {
    if (!['main', 'develop'].includes(branch)) throw new Error('Unsupported integration branch.');
    if (!prefetched) runTrustedProcess('git', ['fetch', '--no-tags', 'origin', `refs/heads/${branch}`], { stdio: 'pipe' });
    const ref = prefetched ? `refs/ci/history/${branch}` : 'FETCH_HEAD';
    const base = runTrustedProcess('git', ['merge-base', 'HEAD', ref], { encoding: 'utf8' }).trim();
    if (!/^[a-f0-9]{40}$/.test(base)) throw new Error('Invalid migration baseline SHA.');
    const target = runTrustedProcess('git', ['rev-parse', ref], { encoding: 'utf8' }).trim();
    if (!/^[a-f0-9]{40}$/.test(target)) throw new Error('Invalid migration target SHA.');
    validateHistory(collect(base, target));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const prefetched = args[0] === '--prefetched';
  const requestedBranches = prefetched ? args.slice(1) : args;
  const branches = requestedBranches.length ? requestedBranches : [process.env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME].filter(Boolean);
  checkHistory(branches, prefetched);
}
