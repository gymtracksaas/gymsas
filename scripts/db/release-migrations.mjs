import { appendFileSync, readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { buildMigrationPlan } from './cutover-plan.mjs';
import { detectDestructiveSql } from './manual-prod.mjs';

const manifestPath = 'supabase/migrations/manifest.json';

export const manifestVersions = (manifest) => Object.keys(manifest).map((name) => name.slice(0, 14)).sort();

export function readReleasedManifest(run = runTrustedProcess) {
  return JSON.parse(run('git', ['show', `refs/remotes/origin/main:${manifestPath}`], { encoding: 'utf8' }));
}

export function planReleaseMigrations({ released, candidate, readSql }) {
  const appliedHistory = manifestVersions(released);
  const { pending } = buildMigrationPlan({
    manifest: candidate, appliedHistory, throughVersion: manifestVersions(candidate).at(-1),
  });
  return { from: appliedHistory.at(-1), pending, refused: detectDestructiveSql(pending, readSql) };
}

export function formatReleaseMigrations({ from, pending, refused }) {
  if (pending.length === 0) return `### Migrations waiting for main\n\nNone. main is at \`${from}\`.\n`;
  const rows = pending.map(({ name }) => {
    const patterns = refused.filter((item) => item.name === name).map((item) => item.pattern);
    return `| \`${name}\` | ${patterns.length > 0 ? `No: ${patterns.join(', ')}` : 'Yes'} |`;
  });
  return [
    '### Migrations waiting for main', '', `main is at \`${from}\`. ${pending.length} waiting.`, '',
    '| Migration | Production job applies it |', '|---|---|', ...rows, '',
  ].join('\n');
}

export function main({ env = process.env, log = console.log, released = readReleasedManifest(), readSql } = {}) {
  const candidate = JSON.parse(readFileSync(new URL(`../../${manifestPath}`, import.meta.url), 'utf8'));
  const plan = planReleaseMigrations({ released, candidate, readSql });
  const report = formatReleaseMigrations(plan);
  log(report);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, report);
  if (env.GITHUB_BASE_REF === 'main' && plan.refused.length > 0) {
    const names = [...new Set(plan.refused.map(({ name }) => name))].join(', ');
    log(`::warning title=Manual migration needed::The production job refuses ${names}. Follow docs/production/database-release.md.`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
