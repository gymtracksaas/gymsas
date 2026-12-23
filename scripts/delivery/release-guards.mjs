export const PRODUCTION_SECRET_NAMES = Object.freeze([
  'PROD_MIGRATION_CA_PEM_B64',
  'PROD_MIGRATION_DATABASE_URL',
  'PROD_RUNTIME_DATABASE_URL',
  'VERCEL_TOKEN',
  'VERCEL_ORG_ID',
  'VERCEL_WEB_PROJECT_ID',
  'VERCEL_API_PROJECT_ID',
  'PROD_SMOKE_OWNER_EMAIL',
  'PROD_SMOKE_OWNER_PASSWORD',
  'PROD_SMOKE_STAFF_EMAIL',
  'PROD_SMOKE_STAFF_PASSWORD',
  'PROD_SUPABASE_PUBLISHABLE_KEY',
  'VERCEL_API_PROTECTION_BYPASS_SECRET',
  'VERCEL_WEB_PROTECTION_BYPASS_SECRET',
  'OPS_REPOSITORY',
  'OPS_TOKEN',
  'BACKUP_PUBLIC_KEY',
]);

export function assertProductionSecretsPresent(env, names = PRODUCTION_SECRET_NAMES) {
  const missing = names.filter((name) => !String(env[name] ?? '').trim());
  if (missing.length > 0) {
    throw new Error(`Missing production secret: ${missing.join(', ')}`);
  }
}

export function productionJobWouldRun({
  repository = 'gymtracksaas/gymsas',
  eventName = 'push',
  ref = 'refs/heads/main',
  productionEnabled = 'true',
} = {}) {
  return repository === 'gymtracksaas/gymsas'
    && eventName === 'push'
    && ref === 'refs/heads/main'
    && productionEnabled === 'true';
}

export function assertPromotionBaselineStable(state, current) {
  if (!state.vercel) throw new Error('Release state is missing Vercel baseline.');
  if (current.webBaselineId !== state.vercel.webBaselineId || current.apiBaselineId !== state.vercel.apiBaselineId) {
    throw new Error('Live production domain baseline drifted before promotion.');
  }
}
