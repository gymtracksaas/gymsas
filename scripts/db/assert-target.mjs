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

  if (target.projectRef !== 'hlycqcypnlycidpgkkyb' ||
      target.apiUrl !== 'https://hlycqcypnlycidpgkkyb.supabase.co') {
    throw new Error('Registered target is not the authorized Gymtrack DEV identity.');
  }

  if (!migrationDatabaseUrl || migrationDatabaseUrl === process.env.DATABASE_URL) {
    throw new Error('A distinct MIGRATION_DATABASE_URL is required; runtime credentials are forbidden.');
  }

  let apiHost;
  let databaseHost;
  try {
    apiHost = new URL(target.apiUrl).hostname;
    const databaseUrl = new URL(migrationDatabaseUrl);
    if (!['postgres:', 'postgresql:'].includes(databaseUrl.protocol) ||
        databaseUrl.pathname !== '/postgres' ||
        (databaseUrl.port && databaseUrl.port !== '5432') ||
        !databaseUrl.username || !databaseUrl.password ||
        [...databaseUrl.searchParams.keys()].some(key => key !== 'sslmode') ||
        (databaseUrl.searchParams.has('sslmode') && databaseUrl.searchParams.get('sslmode') !== 'verify-full')) {
      throw new Error('Invalid migration connection shape.');
    }
    if (process.env.DATABASE_URL) {
      const runtimeUrl = new URL(process.env.DATABASE_URL);
      if (decodeURIComponent(databaseUrl.username) === decodeURIComponent(runtimeUrl.username).replace(/\.hlycqcypnlycidpgkkyb$/, '') &&
          decodeURIComponent(databaseUrl.password) === decodeURIComponent(runtimeUrl.password)) {
        throw new Error('Runtime credential reuse is forbidden.');
      }
    }
    databaseHost = databaseUrl.hostname;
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
