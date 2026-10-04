import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertWriteContext } from './write-context.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';
import { bashPath } from './bash-path.mjs';

export function redactOutput(output, databaseUrl) {
  const password = new URL(databaseUrl).password;
  let safe = output;
  for (const value of [databaseUrl, password, decodeURIComponent(password)].filter(Boolean)) {
    safe = safe.split(value).join('[REDACTED]');
  }
  return safe.replace(/postgres(?:ql)?:\/\/[^\s"']+/gi, '[REDACTED_DATABASE_URL]');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    const command = args.join(' ');
    if (!['migration list', 'db push --dry-run --skip-vault', 'db push --yes --skip-vault'].includes(command)) {
      throw new Error('Unapproved CLI command.');
    }
    if (process.env.CI_DEBUG_TRACE === 'true' || process.env.CI_DEBUG_SERVICES === 'true') {
      throw new Error('Debug tracing is forbidden.');
    }
    const target = process.env.GYMTRACK_TARGET_ENV ?? 'dev';
    if (command.includes('--yes')) assertWriteContext(target);
    verifyMigrationTarget(target);
    const databaseUrl = process.env.MIGRATION_DATABASE_URL;
    const connection = new URL(databaseUrl);
    connection.searchParams.set('sslmode', 'require');
    const result = spawnSync(bashPath(), ['./scripts/db/supabase.sh', ...args, '--db-url', connection.toString()], {
      encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 10 * 60 * 1000,
    });
    process.stdout.write(redactOutput(result.stdout ?? '', databaseUrl));
    process.stderr.write(redactOutput(result.stderr ?? '', databaseUrl));
    process.exitCode = result.error ? 1 : (result.status ?? 1);
  } catch {
    process.stderr.write('Migration CLI failed; credential details suppressed.\n');
    process.exitCode = 1;
  }
}
