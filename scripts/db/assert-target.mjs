import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const registryPath = new URL('../../docs/environments.json',import.meta.url);
export function verifyMigrationTarget(targetName,{targetEnv=process.env.GYMTRACK_TARGET_ENV ?? 'dev',migrationDatabaseUrl=process.env.MIGRATION_DATABASE_URL,registry=JSON.parse(readFileSync(registryPath,'utf8'))}={}) {
  if (!['dev','prod'].includes(targetName) || targetEnv !== targetName) throw new Error('Explicit matching DEV or PROD target required.');
  const target=registry[targetName];
  const expectedRef=targetName === 'dev' ? 'hlycqcypnlycidpgkkyb' : 'jxjdgoleefgdqlfpjsji';
  if (!target?.verified || target.projectRef !== expectedRef || target.apiUrl !== `https://${expectedRef}.supabase.co`) throw new Error('Authorized Gymtrack target identity is unverified or mismatched.');
  const host=target.poolerHost ?? (targetName === 'dev' ? 'aws-1-eu-west-1.pooler.supabase.com' : null);
  if (!host || !host.endsWith('.pooler.supabase.com')) throw new Error('Verified session-pooler host required.');
  if (!migrationDatabaseUrl || migrationDatabaseUrl === process.env.DATABASE_URL) throw new Error('Distinct MIGRATION_DATABASE_URL required; runtime credentials forbidden.');
  try {
    const url=new URL(migrationDatabaseUrl);
    if (!['postgres:','postgresql:'].includes(url.protocol) || url.hostname !== host || url.port !== '5432' || url.pathname !== '/postgres' || decodeURIComponent(url.username) !== `postgres.${expectedRef}` || !url.password || [...url.searchParams.keys()].some(key=>key !== 'sslmode') || (url.searchParams.has('sslmode') && url.searchParams.get('sslmode') !== 'require')) throw new Error();
    if (process.env.DATABASE_URL) {
      const runtime=new URL(process.env.DATABASE_URL);
      const normalize=value=>decodeURIComponent(value).replace(new RegExp(`\\.${expectedRef}$`),'');
      if (normalize(url.username) === normalize(runtime.username) && decodeURIComponent(url.password) === decodeURIComponent(runtime.password)) throw new Error();
    }
  } catch { throw new Error('Invalid migration session-pooler credential or runtime credential reuse.'); }
  return expectedRef;
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(`Verified migration target ${verifyMigrationTarget(process.argv[2] ?? 'dev')}.`); }
  catch(error) { console.error(error.message);process.exitCode=1; }
}
