import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertWriteContext } from './write-context.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';
import { describeSafeMetadata, redactSecrets } from './redact.mjs';
import { verifyLocalMigrations } from './verify-state.mjs';
import { applySteps } from './apply-steps.mjs';
import { withMigrationLock } from './migration-lock.mjs';
import { assertCandidateUnchanged, buildCandidate, readCandidateState } from './migration-candidate.mjs';
import {
  assertNoWriterLockedMigrationPending,
  readAppliedHistory,
} from './apply-cutover-prefix.mjs';

export const manifestPath = 'supabase/migrations/manifest.json';
export const receiptFile = 'migration-dev-receipt.json';
const receiptSchemaVersion = 1;
const utcIsoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function run(file, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { stdio: 'inherit' });
    child.once('error', () => reject(new Error('Migration subprocess could not start.')));
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Migration step failed; inspect the database before retrying.')));
  });
}

function readManifest(cwd) {
  return readFileSync(resolvePath(cwd, manifestPath), 'utf8');
}

export function buildSuccessReceipt({ environment, startedAt, completedAt, candidate, manifest }) {
  for (const [field, value] of Object.entries({ startedAt, completedAt })) {
    if (typeof value !== 'string' || !utcIsoTimestamp.test(value) || Number.isNaN(Date.parse(value))) {
      throw new Error(`Migration receipt ${field} must be a UTC ISO timestamp.`);
    }
  }
  return {
    schemaVersion: receiptSchemaVersion,
    environment,
    status: 'success',
    startedAt,
    completedAt,
    candidate,
    migrations: JSON.parse(manifest),
  };
}

// A reader must never see a partial body: the sibling temporary file is renamed
// into place only after the complete receipt is on disk.
function writeSuccessReceipt(receipt, path) {
  const temporary = `${path}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(receipt, null, 2) + '\n');
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function prepareGuard({ manual, candidate, manifest, cwd = process.cwd(),
  readCandidate = readCandidateState, verifyMigrations = verifyLocalMigrations }) {
  return () => {
    verifyMigrations();
    if (manifest !== readManifest(cwd)) throw new Error('Migration set changed during preparation.');
    if (manual) assertCandidateUnchanged(candidate, readCandidate({ cwd }));
  };
}

export async function applyRegisteredMigrations({ environment, manual, cwd = process.cwd(), openSql,
  run: runStep = run, now = () => new Date().toISOString(), receipt = receiptFile,
  readCandidate = readCandidateState, verifyMigrations = verifyLocalMigrations, lock = withMigrationLock,
  readHistory = readAppliedHistory }) {
  const receiptPath = resolvePath(cwd, receipt);
  // Stale success evidence is destroyed before the attempt, so a later failure
  // cannot leave an earlier run's receipt standing as current.
  rmSync(receiptPath, { force: true });
  const startedAt = now();
  // A protected CI checkout legitimately carries build artifacts and report
  // files, so candidate identity is captured only for interactive manual DEV.
  const candidate = manual ? buildCandidate(readCandidate({ cwd })) : null;
  verifyMigrations();
  const manifest = readManifest(cwd);
  const sql = openSql();
  try {
    // The same session holds the lock throughout local and CI application.
    await lock(sql, async (connection) => {
      // A migration that changes what a legacy writer can see may only be
      // installed by the staged cutover, which holds the writer lock.
      const history = await readHistory(connection);
      const registered = Object.keys(JSON.parse(manifest)).map((name) => name.slice(0, 14));
      assertNoWriterLockedMigrationPending({
        pendingVersions: registered.filter((version) => !history.includes(version)),
      });
      await applySteps({ run: runStep, manual,
        verifyFiles: prepareGuard({ manual, candidate, manifest, cwd, readCandidate, verifyMigrations }) });
      if (manual) {
        writeSuccessReceipt(buildSuccessReceipt({ environment, startedAt, completedAt: now(), candidate, manifest }), receiptPath);
      }
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function main() {
  const target = process.argv[2];
  const manual = process.env.GYMTRACK_MANUAL_DEV === 'confirmed' && !process.env.CI;
  try {
    assertWriteContext(target);
    verifyMigrationTarget(target);
    const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
    await applyRegisteredMigrations({
      environment: target,
      manual,
      openSql: () => (require('postgres').default ?? require('postgres'))(process.env.MIGRATION_DATABASE_URL, {
        ssl: 'require', prepare: false, max: 1, connect_timeout: 15, idle_timeout: 0, onnotice: () => {},
      }),
    });
  } catch (error) {
    if (error?.operatorMessage) {
      const message = redactSecrets(error.operatorMessage);
      const metadata = describeSafeMetadata(error.cause);
      console.error(metadata ? `${message} Cause: ${metadata}` : message);
    } else {
      const metadata = describeSafeMetadata(error);
      console.error(metadata
        ? `Migration application failed or is locked. Inspect history and catalogs before retrying. Reason: ${metadata}; credential details suppressed.`
        : 'Migration application failed or is locked. Inspect history and catalogs before retrying. Credential details suppressed.');
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolvePath(process.argv[1])).href) await main();
