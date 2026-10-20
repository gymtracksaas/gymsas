import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { assertWriteContext } from './write-context.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';
import { verifyLocalMigrations } from './verify-state.mjs';
import { withMigrationLock } from './migration-lock.mjs';
import { assertCandidateUnchanged, buildCandidate, readCandidateState } from './migration-candidate.mjs';
import {
  buildMigrationPlan,
  CUTOVER_LOCK_RELATION,
  CUTOVER_WRITER_LOCK_VERSIONS,
} from './cutover-plan.mjs';

/**
 * The staged cutover apply (GYM-77).
 *
 * The plain apply path installs every pending migration at once. The GYM-77
 * cutover needs two things the plain path cannot give:
 *
 *   1. a boundary — install exactly the registered prefix up to a reviewed
 *      version and stop, so the corrected API can be deployed between the two
 *      steps;
 *   2. a writer lock — the correcting migration removes the public receipt
 *      policy, and its own backfill has to be atomic with respect to the
 *      writers that are still running. A lock held on another connection does
 *      not protect the backfill, so the lock is taken in the same transaction
 *      that installs the migration.
 *
 * The registered SQL is executed verbatim. The executor only wraps it in a
 * transaction that holds the writer lock, and it records the applied version in
 * the migration history the same way the migration CLI does.
 */

export const manifestPath = 'supabase/migrations/manifest.json';
export const receiptFile = 'migration-dev-receipt.json';
const receiptSchemaVersion = 1;
const lockTimeoutSeconds = 30;
const statementTimeoutSeconds = 120;
const utcIsoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function readManifest(cwd) {
  return JSON.parse(readFileSync(resolvePath(cwd, manifestPath), 'utf8'));
}

export function buildCutoverReceipt({ environment, startedAt, completedAt, candidate, plan, manifest }) {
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
    boundary: plan.boundary,
    appliedVersions: plan.selected.map((entry) => entry.version),
    appliedChecksums: plan.checksums,
    migrations: JSON.parse(manifest),
  };
}

// A reader must never see a partial body: the sibling temporary file is
// renamed into place only after the complete receipt is on disk.
function writeSuccessReceipt(receipt, path) {
  const temporary = `${path}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(receipt, null, 2) + '\n');
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** The versions the target has already applied, in order. */
export async function readAppliedHistory(sql) {
  const rows = await sql`SELECT version FROM supabase_migrations.schema_migrations ORDER BY version`;
  return rows.map((row) => String(row.version));
}

/**
 * Install one registered migration.
 *
 * The registered file text is executed verbatim inside a transaction that
 * holds the writer lock, so the migration's own backfill and its policy change
 * happen while no legacy writer can commit an applicant row. The registered
 * bytes on disk are never rewritten.
 */
export async function applyMigrationFile(sql, { migration, text }) {
  await sql.unsafe('BEGIN');
  try {
    await sql.unsafe(`SET LOCAL lock_timeout = '${lockTimeoutSeconds}s'`);
    await sql.unsafe(`SET LOCAL statement_timeout = '${statementTimeoutSeconds}s'`);
    await sql.unsafe(`LOCK TABLE ${CUTOVER_LOCK_RELATION} IN ACCESS EXCLUSIVE MODE`);
    await sql.unsafe(text);
  } catch (error) {
    // The failed statement aborted the transaction; ending it releases the lock.
    await sql.unsafe('COMMIT').catch(() => undefined);
    throw error;
  }
  // The registered file ends its own transaction, so the lock is already
  // released here. The extra COMMIT is harmless when it is not needed.
  await sql.unsafe('COMMIT').catch(() => undefined);
  return migration.version;
}

/** Record an applied version the way the migration CLI records it. */
export async function recordAppliedVersion(sql, { migration, text }) {
  const columns = await sql`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'supabase_migrations' AND table_name = 'schema_migrations'`;
  const names = columns.map((row) => String(row.column_name));
  if (!names.includes('version')) {
    throw new Error('The migration history table does not record versions.');
  }
  const selected = ['version'];
  const values = [migration.version];
  if (names.includes('name')) {
    selected.push('name');
    values.push(migration.name);
  }
  if (names.includes('statements')) {
    selected.push('statements');
    values.push(text);
  }
  const placeholders = selected.map((_, index) => `$${index + 1}`).join(', ');
  await sql.unsafe(
    `INSERT INTO supabase_migrations.schema_migrations (${selected.join(', ')}) VALUES (${placeholders})`,
    values,
  );
}

/**
 * The plain apply path may not install a version that needs the writer lock.
 *
 * The staged cutover is the only procedure that holds the lock, so a plain
 * `db push` of the same migration would install it without it.
 */
export function assertNoWriterLockedMigrationPending({ pendingVersions }) {
  for (const version of pendingVersions) {
    if (CUTOVER_WRITER_LOCK_VERSIONS.includes(version)) {
      throw new Error(
        `Migration ${version} may only be installed by the staged cutover procedure, because it changes what a legacy writer can see.`,
      );
    }
  }
}

/**
 * Install a validated registered prefix and stop at the boundary.
 *
 * The order is the point: the manifest and the candidate are verified before
 * the first write, the plan is computed from the *actual* applied history, and
 * the receipt is written only after the boundary verified. A failed
 * verification therefore cannot leave a success receipt behind.
 */
export async function applyCutoverPrefix({
  environment,
  throughVersion,
  cwd = process.cwd(),
  openSql,
  now = () => new Date().toISOString(),
  receipt = receiptFile,
  readCandidate = readCandidateState,
  verifyMigrations = verifyLocalMigrations,
  lock = withMigrationLock,
  readHistory = readAppliedHistory,
  applyMigration = applyMigrationFile,
  recordVersion = recordAppliedVersion,
  verifyBoundary = verifyCutoverBoundary,
}) {
  const receiptPath = resolvePath(cwd, receipt);
  // Stale success evidence is destroyed before the attempt, so a later failure
  // cannot leave an earlier run's receipt standing as current.
  rmSync(receiptPath, { force: true });
  const startedAt = now();
  const candidate = buildCandidate(readCandidate({ cwd }));
  verifyMigrations();
  const manifest = readManifest(cwd);
  const sql = openSql();
  try {
    // The same session holds the advisory lock throughout the application.
    await lock(sql, async (connection) => {
      const history = await readHistory(connection);
      const plan = buildMigrationPlan({ manifest, appliedHistory: history, throughVersion });
      // The reviewed candidate must not have moved since it was captured.
      assertCandidateUnchanged(candidate, readCandidate({ cwd }));
      for (const migration of plan.pending) {
        const text = readFileSync(
          resolvePath(cwd, 'supabase/migrations', migration.name),
          'utf8',
        );
        await applyMigration(connection, { migration, text });
        await recordVersion(connection, { migration, text });
      }
      await verifyBoundary({ boundary: plan.boundary, sql: connection, environment });
      writeSuccessReceipt(
        buildCutoverReceipt({
          environment,
          startedAt,
          completedAt: now(),
          candidate,
          plan,
          manifest: JSON.stringify(manifest),
        }),
        receiptPath,
      );
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/**
 * The boundary proof of a staged apply.
 *
 * It checks that the target really carries the planned prefix, that every
 * applicant row has its technical receipt — the invariant the correcting
 * migration depends on — and that the live schema matches the boundary's
 * reviewed catalog.
 */
export async function verifyCutoverBoundary({ boundary, sql, environment, verifyCatalog = verifyCatalogAtBoundary }) {
  const history = await readAppliedHistory(sql);
  if (history.at(-1) !== boundary) {
    throw new Error('The applied migration history does not end at the planned boundary.');
  }
  const [missing] = await sql`SELECT count(*)::int AS missing FROM private.demo_requests d
    WHERE NOT EXISTS (
      SELECT 1 FROM private.demo_request_receipts r
      WHERE r.idempotency_key_hash = d.idempotency_key_hash
    )`;
  if (Number(missing?.missing ?? 0) !== 0) {
    throw new Error('An applicant row has no technical receipt; the cutover is incomplete.');
  }
  const [mismatched] = await sql`SELECT count(*)::int AS mismatched FROM private.demo_requests d
    JOIN private.demo_request_receipts r ON r.idempotency_key_hash = d.idempotency_key_hash
    WHERE r.request_fingerprint <> d.request_fingerprint`;
  if (Number(mismatched?.mismatched ?? 0) !== 0) {
    throw new Error('A technical receipt does not match its applicant row; the cutover is incomplete.');
  }
  await verifyCatalog({ boundary, sql, environment });
  return { environment, boundary, history };
}

/**
 * The catalog proof of a staged apply.
 *
 * The live schema has to match the reviewed catalog of the boundary the apply
 * stopped at, not the catalog of the newest registered migration.
 */
export async function verifyCatalogAtBoundary({ boundary, sql, environment }) {
  const { inspectCatalog, verifySnapshot, registeredMigrationVersions } = await import('./verify-state.mjs');
  const history = await readAppliedHistory(sql);
  const registered = registeredMigrationVersions();
  const boundaryIndex = registered.indexOf(boundary);
  if (boundaryIndex < 0) {
    throw new Error(`Unknown migration boundary: ${boundary}.`);
  }
  // The live schema has to match the reviewed catalog of the boundary the
  // apply stopped at, and the applied history has to be exactly the registered
  // prefix up to that boundary.
  const expectedVersions = registered.slice(0, boundaryIndex + 1);
  const state = await sql.begin('read only', (tx) => inspectCatalog(tx, 'dev'));
  verifySnapshot('after', state, 'dev', expectedVersions);
  return { environment, boundary, history };
}

async function main() {
  const target = process.argv[2];
  const throughVersion = process.argv[3];
  const manual = process.env.GYMTRACK_MANUAL_DEV === 'confirmed' && !process.env.CI;
  try {
    if (!throughVersion) throw new Error('The staged cutover needs an explicit boundary version.');
    assertWriteContext(target);
    verifyMigrationTarget(target);
    const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
    await applyCutoverPrefix({
      environment: target,
      throughVersion,
      openSql: () => require('postgres')(process.env.MIGRATION_DATABASE_URL, {
        ssl: 'require', prepare: false, max: 1, connect_timeout: 15, idle_timeout: 0, onnotice: () => {},
      }),
    });
  } catch (error) {
    console.error(error?.operatorMessage ?? 'Staged cutover failed or is locked. Inspect history and catalogs before retrying; credential details suppressed.');
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolvePath(process.argv[1])).href) await main();
