import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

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
  'PROD_SUPABASE_PUBLISHABLE_KEY',
  'VERCEL_API_PROTECTION_BYPASS_SECRET',
  'VERCEL_WEB_PROTECTION_BYPASS_SECRET',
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

export function readReleaseState(statePath = `${process.env.RUNNER_TEMP}/release-state/release.json`) {
  return JSON.parse(readFileSync(statePath, 'utf8'));
}

export function assertStagedSmokePassed(state) {
  if (!state.stagedSmoke?.passed) {
    throw new Error('Refusing promotion without passing staged smoke.');
  }
}

export function assertPromotionBaselineStable(state, current) {
  if (!state.vercel) throw new Error('Release state is missing Vercel baseline.');
  if (current.webBaselineId !== state.vercel.webBaselineId || current.apiBaselineId !== state.vercel.apiBaselineId) {
    throw new Error('Live production domain baseline drifted before promotion.');
  }
}

export function assertLiveSmokePassed(state) {
  if (state.liveSmoke?.passed !== true) {
    throw new Error('Refusing to complete release without passing live smoke.');
  }
}

export async function main(argv = process.argv.slice(2)) {
  const [command, ...rest] = argv;
  switch (command) {
    case 'assert-secrets':
      assertProductionSecretsPresent(process.env);
      return;
    case 'assert-staged-smoke':
      assertStagedSmokePassed(readReleaseState());
      return;
    case 'assert-baseline-stable': {
      const current = JSON.parse(readFileSync(0, 'utf8'));
      assertPromotionBaselineStable(readReleaseState(), current);
      return;
    }
    case 'assert-live-smoke':
      assertLiveSmokePassed(readReleaseState());
      return;
    default:
      throw new Error(
        'Usage: release-guards.mjs <assert-secrets|assert-staged-smoke|assert-baseline-stable|assert-live-smoke>',
      );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error?.message ?? 'Release guard failed.');
    process.exitCode = 1;
  });
}