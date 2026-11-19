import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { readFileSync } from 'node:fs';
import { bashPath } from './bash-path.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';
import { verifyLocalMigrations } from './verify-state.mjs';

try {
  const arguments_ = process.argv.slice(2);
  const stagedIndex = arguments_.indexOf('--through');
  const throughVersion = stagedIndex >= 0 ? arguments_[stagedIndex + 1] : '';
  const unexpected = arguments_.filter((value, index) =>
    index !== stagedIndex && index !== stagedIndex + 1,
  );
  if (unexpected.length > 0 || (stagedIndex >= 0 && !/^\d{14}$/.test(throughVersion ?? ''))) {
    throw new Error('Usage: db:apply:dev [--through <version>].');
  }
  if (process.env.CI || process.env.CI_JOB_NAME || process.env.CI_PIPELINE_SOURCE) throw new Error('This command is for interactive local DEV use only.');
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('An interactive terminal is required.');
  if (process.env.CI_DEBUG_TRACE === 'true' || process.env.CI_DEBUG_SERVICES === 'true') throw new Error('Debug tracing is forbidden.');
  verifyMigrationTarget('dev', { targetEnv: 'dev' });
  verifyLocalMigrations();
  console.log('Shared DEV target verified. Coordinate with the team before changing its schema.');
  console.log('Registered migrations (already applied migrations will be skipped):');
  console.log(Object.keys(JSON.parse(readFileSync('supabase/migrations/manifest.json', 'utf8'))).join('\n'));
  const staged = throughVersion ? ` up to ${throughVersion}` : '';
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  let answer;
  try { answer = await prompt.question(`Type APPLY DEV to run checks, dry-run and apply${staged}: `); }
  finally { prompt.close(); }
  if (answer !== 'APPLY DEV') throw new Error('Migration cancelled.');
  const child = spawn(bashPath(), ['scripts/db/migrate.sh', 'apply', 'dev', ...(throughVersion ? [throughVersion] : [])], {
    stdio: 'inherit', env: { ...process.env, GYMTRACK_MANUAL_DEV: 'confirmed', GYMTRACK_TARGET_ENV: 'dev' },
  });
  child.once('error', () => { console.error('Bash is required (Git Bash on Windows).'); process.exitCode = 1; });
  child.once('exit', code => { process.exitCode = code ?? 1; });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
