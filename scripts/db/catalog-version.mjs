import { readFileSync } from 'node:fs';

const manifest = new URL('../../supabase/migrations/manifest.json', import.meta.url);

export function latestRegisteredVersion(manifestPath = manifest) {
  const versions = Object.keys(JSON.parse(readFileSync(manifestPath, 'utf8')))
    .map(name => name.slice(0, 14))
    .sort((a, b) => a.localeCompare(b));
  const latest = versions.at(-1);
  if (!/^\d{14}$/.test(latest ?? '')) throw new Error('No registered migration version in manifest.');
  return latest;
}

export function resolveCatalogVersion(argv, defaultVersion) {
  if (argv.length === 0) return defaultVersion;
  if (argv.length === 1) return argv[0].match(/^--catalog-version=(\d{14})$/)?.[1] ?? null;
  return null;
}
