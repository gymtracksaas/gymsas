import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const registryPath = fileURLToPath(new URL('../../docs/environments.json', import.meta.url));

export function verifyMigrationTarget(
  targetName,
  {
    targetEnv = process.env.GYMTRACK_TARGET_ENV ?? 'dev',
    migrationDatabaseUrl = process.env.MIGRATION_DATABASE_URL,
    registry = JSON.parse(readFileSync(registryPath, 'utf8')),
  } = {},
) {
  if (targetName !== 'dev') {
    throw new Error('This command can target DEV only; use the controlled release workflow for PROD.');
  }

  if (targetEnv !== 'dev') {
    throw new Error('GYMTRACK_TARGET_ENV must be dev for the DEV migration workflow.');
  }

  const target = registry.dev;
  if (!target?.verified || !target.projectRef || !target.apiUrl) {
    throw new Error('DEV target is BLOCKED until a Gymtrack DEV project is verified in docs/environments.json.');
  }

  let apiHost;
  let databaseHost;
  try {
    apiHost = new URL(target.apiUrl).hostname;
    databaseHost = new URL(migrationDatabaseUrl).hostname;
  } catch {
    throw new Error('A valid migration database URL and verified DEV API URL are required.');
  }

  if (apiHost !== `${target.projectRef}.supabase.co`) {
    throw new Error('Registered DEV project ref and API hostname do not match.');
  }

  if (databaseHost !== `db.${target.projectRef}.supabase.co`) {
    throw new Error('Migration database host does not match the registered DEV project ref.');
  }

  return target.projectRef;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const projectRef = verifyMigrationTarget(process.argv[2] ?? 'dev');
    process.stdout.write(`Verified DEV project ${projectRef}.\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
