import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { buildMigrationPlan } from './cutover-plan.mjs';
import { migrationRisks, unreviewedRisks } from './reviewed-migrations.mjs';

const manifestPath = 'supabase/migrations/manifest.json';

export const manifestVersions = (manifest) => Object.keys(manifest).map((name) => name.slice(0, 14)).sort(
  (a, b) => (a < b ? -1 : a > b ? 1 : 0),
);

export function readReleasedManifest(run = runTrustedProcess) {
  return JSON.parse(run('git', ['show', `refs/remotes/origin/main:${manifestPath}`], { encoding: 'utf8' }));
}

export function planReleaseMigrations({ released, candidate, readSql, reviews }) {
  const appliedHistory = manifestVersions(released);
  const { pending } = buildMigrationPlan({
    manifest: candidate, appliedHistory, throughVersion: manifestVersions(candidate).at(-1),
  });
  return {
    from: appliedHistory.at(-1),
    pending,
    risky: migrationRisks(pending, readSql),
    refused: unreviewedRisks(pending, { readSql, reviews }),
  };
}

export function formatReleaseMigrations({ from, pending, risky, refused }) {
  if (pending.length === 0) return `### Migrations waiting for main\n\nNone. main is at \`${from}\`.\n`;
  const labels = (items, name) => [...new Set(items.filter((item) => item.name === name).map(({ label }) => label))].join(', ');
  const rows = pending.map(({ name }) => {
    const unreviewed = labels(refused, name);
    return `| \`${name}\` | ${labels(risky, name) || 'None'} | ${unreviewed ? `No, review needed: ${unreviewed}` : 'Yes'} |`;
  });
  return [
    '### Migrations waiting for main', '', `main is at \`${from}\`. ${pending.length} waiting.`, '',
    '| Migration | Risk | Production job applies it |', '|---|---|---|', ...rows, '',
  ].join('\n');
}

export function main({ env = process.env, log = console.log, released = readReleasedManifest(), readSql, reviews } = {}) {
  const candidate = JSON.parse(readFileSync(new URL(`../../${manifestPath}`, import.meta.url), 'utf8'));
  const plan = planReleaseMigrations({ released, candidate, readSql, reviews });
  const report = formatReleaseMigrations(plan);
  log(report);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, report);
  if (env.GITHUB_BASE_REF === 'main' && plan.refused.length > 0) {
    const names = [...new Set(plan.refused.map(({ name }) => name))].join(', ');
    log(`::error title=Migration review needed::The production job refuses ${names}. Follow docs/production/database-release.md.`);
    return false;
  }
  return true;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && !main()) process.exitCode = 1;
