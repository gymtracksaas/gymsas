import { createHash } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { resolve as resolvePath } from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { assertWriteContext } from './write-context.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';
import { describeSafeMetadata, redactSecrets } from './redact.mjs';
import { verifyLocalMigrations } from './verify-state.mjs';
import { withMigrationLock } from './migration-lock.mjs';
import { assertCandidateUnchanged, buildCandidate, readCandidateState } from './migration-candidate.mjs';
import {
  buildMigrationPlan,
  CUTOVER_LOCK_RELATION,
  CUTOVER_WRITER_LOCK_VERSIONS,
} from './cutover-plan.mjs';
import { splitMigrationStatements } from './sql-statements.mjs';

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
 * The registered SQL is executed verbatim. The executor does not assume that
 * its own transaction survives the registered file's `COMMIT`: a registered
 * file that ends its transaction commits the schema, and the history row is
 * recorded afterwards. That leaves one ambiguous state — the schema committed
 * while the history row is missing — and the executor detects it before it
 * writes anything, because a migration whose schema is already installed must
 * never be run again.
 *
 * The migration history is written in the shape the pinned Supabase CLI reads
 * and writes: `version`, `name` and the executed `statements`. The CLI's own
 * read query is used to verify the row, so the recorded history is exactly
 * what `supabase migration list` and `supabase migration repair` expect.
 */

export const manifestPath = 'supabase/migrations/manifest.json';
export const receiptFile = 'migration-dev-receipt.json';
export const receiptInvariantVersion = '20261019170000';
const receiptSchemaVersion = 1;
const lockTimeoutSeconds = 30;
const statementTimeoutSeconds = 120;
const utcIsoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The pinned CLI's own history read. */
export const MIGRATION_HISTORY_SELECT =
  'SELECT version, coalesce(name, \'\') as name, statements FROM supabase_migrations.schema_migrations';

function operatorFailure(phase, version, action, cause) {
  const diagnostic = `Staged cutover ${phase}${version ? ` (${version})` : ''}: ${action}`;
  const error = new Error(diagnostic, { cause });
  error.operatorMessage = diagnostic;
  error.phase = phase;
  error.version = version;
  return error;
}

function historyRecovery(version, cause, environment) {
  if (environment === 'prod') {
    return operatorFailure('history recording uncertain', version,
      'Stop PROD writes. Schema may be committed. Do not replay migration SQL. '
      + 'Reconcile the live ledger, catalog, grants and data using docs/production/database-release.md. '
      + 'If the history row is absent, obtain separate PROD authorization before repairing it.', cause);
  }
  return operatorFailure('history recording uncertain', version,
    'Schema may be committed; history recording or read-back did not complete. Do not replay migration SQL. '
    + 'Inspect live history and the full reviewed catalog/security state. If the version is absent and its complete '
    + 'effects are confirmed, obtain reviewed operator authorization before using '
    + `node scripts/db/run-cli.mjs migration repair ${version} --status applied. `
    + 'If already recorded, do not repair; correct any drift and re-run the same boundary for verification.', cause);
}

function readManifest(cwd) {
  return JSON.parse(readFileSync(resolvePath(cwd, manifestPath), 'utf8'));
}

export function buildCutoverReceipt({ environment, startedAt, completedAt, candidate, plan, manifest, release }) {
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
    ...(release && {
      releaseTag: release.tag,
      projectRef: release.projectRef,
      previousHead: release.from,
      installedVersions: plan.pending.map(({ version }) => version),
    }),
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
export async function readAppliedHistory(connection) {
  const rows = await connection`SELECT version FROM supabase_migrations.schema_migrations ORDER BY version`;
  return rows.map((row) => String(row.version));
}

async function readBootstrapHistory(connection) {
  const [ledger] = await connection`SELECT to_regclass('supabase_migrations.schema_migrations') IS NOT NULL AS present`;
  return ledger.present ? readAppliedHistory(connection) : [];
}

async function initializeHistory(connection) {
  await connection.unsafe(`
    CREATE SCHEMA IF NOT EXISTS supabase_migrations;
    CREATE TABLE IF NOT EXISTS supabase_migrations.schema_migrations (
      version text PRIMARY KEY,
      name text,
      statements text[]
    );
  `);
}

/**
 * Record an applied version the way the pinned Supabase CLI records it.
 *
 * The CLI stores the version, the migration name without its version prefix
 * and the executed statements, and reads them back with
 * `MIGRATION_HISTORY_SELECT`. The row is read back with that same query, so
 * the recorded history is proven to be readable by the CLI.
 */
export async function recordAppliedVersion(connection, { migration, statements }) {
  const name = migration.name.replace(/^\d{14}_/, '').replace(/\.sql$/, '');
  await connection.unsafe(
    'INSERT INTO supabase_migrations.schema_migrations(version, name, statements) VALUES ($1, $2, $3::text[])',
    [migration.version, name, statements],
  );
  const rows = await connection.unsafe(`${MIGRATION_HISTORY_SELECT} WHERE version = $1`, [
    migration.version,
  ]);
  const row = rows[0];
  if (!row || String(row.version) !== migration.version || String(row.name) !== name) {
    throw new Error('The recorded migration history is not readable in the expected shape.');
  }
  return row;
}

/**
 * Install one registered migration.
 *
 * The registered file text is executed verbatim inside a transaction that
 * holds the writer lock, so the migration's own backfill and its policy change
 * happen while no legacy writer can commit an applicant row. The registered
 * bytes on disk are never rewritten.
 *
 * A registered file that ends its own transaction commits the schema, so the
 * executor does not assume its transaction is still open afterwards: the
 * history row is recorded in a statement of its own, and a failure there is
 * reported as the ambiguous state it is.
 */
export async function applyMigrationFile(connection, { migration, text }) {
  await connection.unsafe('BEGIN');
  try {
    await connection.unsafe(`SET LOCAL lock_timeout = '${lockTimeoutSeconds}s'`);
    await connection.unsafe(`SET LOCAL statement_timeout = '${statementTimeoutSeconds}s'`);
    if (CUTOVER_WRITER_LOCK_VERSIONS.includes(migration.version)) {
      await connection.unsafe(`LOCK TABLE ${CUTOVER_LOCK_RELATION} IN ACCESS EXCLUSIVE MODE`);
    }
    await connection.unsafe(text);
  } catch (error) {
    // The failed statement aborted the transaction: roll it back so the lock is
    // released and nothing is half applied.
    await connection.unsafe('ROLLBACK').catch(() => undefined);
    throw error;
  }
  return migration.version;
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
 * The live checks that run before the first migration statement.
 *
 * The URL and the manifest are not enough: the target's own creator identity,
 * its recorded history and its live schema are checked against the reviewed
 * expectations, so a target that drifted, was installed by the wrong role or
 * carries a history this branch does not know about is refused before
 * anything is written.
 */
export async function verifyLivePreconditions({ connection, plan, appliedHistory, creatorContract = 'dev', environment = 'dev' }) {
  const { inspectCatalog, verifySnapshot, adminCatalogMatches, loadCatalog, resolveCreatorContract } =
    await import('./verify-state.mjs');
  let state;
  try {
    const creator = resolveCreatorContract(creatorContract);
    state = await inspectCatalog(connection, creator);
    verifySnapshot('before', state, creator);
  } catch (cause) {
    const appliedHead = appliedHistory.at(-1);
    const ahead = plan.pending[0];
    // This comparison diagnoses a possible lost history row only. It never
    // replaces the complete snapshot/security proof or authorizes a repair.
    if (state && appliedHead && ahead && !adminCatalogMatches(loadCatalog(appliedHead), state)
      && adminCatalogMatches(loadCatalog(ahead.version), state)) {
      throw historyRecovery(ahead.version, cause, environment);
    }
    throw operatorFailure('pre-write verification', ahead?.version ?? appliedHead,
      'Target does not match the recorded migration history or creator/security contract. '
      + 'No migration SQL ran. Inspect and correct the target before retrying.', cause);
  }
  return state;
}

/**
 * The boundary proof of a staged apply.
 *
 * It checks that the target really carries the planned prefix, that every
 * applicant row has its technical receipt — the invariant the correcting
 * migration depends on — and that the live schema matches the boundary's
 * reviewed catalog.
 */
export async function verifyCutoverBoundary({ boundary, connection, environment, creatorContract = 'dev', verifyCatalog = verifyCatalogAtBoundary }) {
  const history = await readAppliedHistory(connection);
  if (history.at(-1) !== boundary) {
    throw new Error('The applied migration history does not end at the planned boundary.');
  }
  if (boundary >= receiptInvariantVersion) {
    if (environment === 'prod') {
      await connection.unsafe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      try {
        // PostgreSQL raises instead of returning counts filtered by RLS.
        await connection.unsafe('SET LOCAL row_security = off');
        await verifyDemoReceipts(connection);
        await connection.unsafe('COMMIT');
      } catch (error) {
        await connection.unsafe('ROLLBACK').catch(() => undefined);
        throw error;
      }
    } else {
      await verifyDemoReceipts(connection);
    }
  }
  await verifyCatalog({ boundary, connection, environment, creatorContract });
  return { environment, boundary, history };
}

async function verifyDemoReceipts(connection) {
  const [missing] = await connection`SELECT count(*)::int AS missing FROM private.demo_requests d
    WHERE NOT EXISTS (
      SELECT 1 FROM private.demo_request_receipts r
      WHERE r.idempotency_key_hash = d.idempotency_key_hash
    )`;
  if (missing?.missing !== 0) {
    throw new Error('An applicant row has no technical receipt; the cutover is incomplete.');
  }
  const [mismatched] = await connection`SELECT count(*)::int AS mismatched FROM private.demo_requests d
    JOIN private.demo_request_receipts r ON r.idempotency_key_hash = d.idempotency_key_hash
    WHERE r.request_fingerprint <> d.request_fingerprint`;
  if (mismatched?.mismatched !== 0) {
    throw new Error('A technical receipt does not match its applicant row; the cutover is incomplete.');
  }
}

/**
 * The catalog proof of a staged apply.
 *
 * The live schema has to match the reviewed catalog of the boundary the apply
 * stopped at, not the catalog of the newest registered migration. The check
 * runs on the same reserved connection that holds the advisory lock, in an
 * explicit read-only transaction that is rolled back when it fails.
 */
export async function verifyCatalogAtBoundary({ boundary, connection, environment, creatorContract = 'dev' }) {
  const { inspectCatalog, verifySnapshot, registeredMigrationVersions } =
    await import('./verify-state.mjs');
  const registered = registeredMigrationVersions();
  const boundaryIndex = registered.indexOf(boundary);
  if (boundaryIndex < 0) {
    throw new Error(`Unknown migration boundary: ${boundary}.`);
  }
  const expectedVersions = registered.slice(0, boundaryIndex + 1);
  await connection.unsafe('BEGIN TRANSACTION READ ONLY');
  try {
    const state = await inspectCatalog(connection, creatorContract);
    verifySnapshot('after', state, creatorContract, expectedVersions);
    await connection.unsafe('COMMIT');
  } catch (error) {
    await connection.unsafe('ROLLBACK').catch(() => undefined);
    throw error;
  }
  return { environment, boundary };
}

/**
 * Install a validated registered prefix and stop at the boundary.
 *
 * The order is the point: the manifest and the candidate are verified before
 * the first write, the live target is checked against the reviewed
 * expectations, the plan is computed from the *actual* applied history, and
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
  verifyPreconditions = verifyLivePreconditions,
  verifyBoundary = verifyCutoverBoundary,
  creatorContract = 'dev',
  release,
}) {
  const receiptPath = resolvePath(cwd, receipt);
  // Stale success evidence is destroyed before the attempt, so a later failure
  // cannot leave an earlier run's receipt standing as current.
  rmSync(receiptPath, { force: true });
  const startedAt = now();
  const candidate = buildCandidate(readCandidate({ cwd }));
  if (release && candidate.sha !== release.sha) {
    throw new Error('The checkout moved away from the approved release SHA.');
  }
  verifyMigrations();
  const manifest = readManifest(cwd);
  const sql = openSql();
  try {
    // The same session holds the lock throughout the application and the
    // verification, and the work runs on that reserved connection.
    await lock(sql, async (connection) => {
      const history = release ? await readBootstrapHistory(connection) : await readHistory(connection);
      if (release && (history.at(-1) ?? 'empty') !== release.from) {
        throw operatorFailure('pre-write verification', null,
          'Live migration history differs from the approved starting boundary. No migration SQL ran.');
      }
      const plan = buildMigrationPlan({ manifest, appliedHistory: history, throughVersion });
      // The reviewed candidate must not have moved since it was captured.
      assertCandidateUnchanged(candidate, readCandidate({ cwd }));
      // The live target has to match the reviewed expectations before the first
      // migration statement runs.
      await verifyPreconditions({ connection, plan, appliedHistory: history, creatorContract, environment });

      if (environment === 'prod') {
        // The registered receipt backfills must also see rows under FORCE RLS.
        const [role] = await connection`SELECT rolsuper OR rolbypassrls AS full_visibility
          FROM pg_roles WHERE rolname = current_user`;
        if (role?.full_visibility !== true) {
          throw operatorFailure('pre-write verification', plan.boundary,
            'The approved PROD migration role lacks full visibility for receipt backfills and verification. No migration SQL ran.');
        }
      }

      if (release && history.length === 0) await initializeHistory(connection);
      for (const migration of plan.pending) {
        const text = readFileSync(
          resolvePath(cwd, 'supabase/migrations', migration.name),
          'utf8',
        );
        if (createHash('sha256').update(text).digest('hex') !== migration.checksum) {
          throw operatorFailure('checksum verification', migration.version,
            'Registered SQL changed during preparation. Stop and inspect before retrying.');
        }
        const statements = splitMigrationStatements(text);
        try {
          await applyMigration(connection, { migration, text });
        } catch (cause) {
          throw operatorFailure('migration execution uncertain', migration.version,
            'Execution failed; rollback was attempted. Inspect live schema and history before retrying. '
            + 'Do not replay SQL unless the prior transaction is confirmed rolled back.', cause);
        }
        try {
          await recordVersion(connection, { migration, statements });
          await connection.unsafe('COMMIT');
        } catch (error) {
          await connection.unsafe('ROLLBACK').catch(() => undefined);
          throw historyRecovery(migration.version, error, environment);
        }
      }

      try {
        await verifyBoundary({ boundary: plan.boundary, connection, environment, creatorContract });
      } catch (cause) {
        throw operatorFailure('post-verification', plan.boundary,
          'The selected migrations are recorded, but verification failed. Inspect and correct the target, '
          + `then re-run the same boundary ${plan.boundary} for re-verification without duplicate SQL/history.`, cause);
      }
      writeSuccessReceipt(
        buildCutoverReceipt({
          environment,
          startedAt,
          completedAt: now(),
          candidate,
          plan,
          manifest: JSON.stringify(manifest),
          release,
        }),
        receiptPath,
      );
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

export async function main({ argv = process.argv, execute = applyCutoverPrefix, authorize = assertWriteContext, verifyTarget = verifyMigrationTarget } = {}) {
  const target = argv[2];
  const throughVersion = argv[3];
  try {
    if (!throughVersion) throw new Error('The staged cutover needs an explicit boundary version.');
    authorize(target);
    verifyTarget(target);
    const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
    await execute({
      environment: target,
      creatorContract: target,
      throughVersion,
      openSql: () => (require('postgres').default ?? require('postgres'))(process.env.MIGRATION_DATABASE_URL, {
        ssl: 'require', prepare: false, max: 1, connect_timeout: 15, idle_timeout: 0, onnotice: () => {},
      }),
    });
  } catch (error) {
    if (error?.operatorMessage) {
      const message = redactSecrets(error.operatorMessage);
      const metadata = describeSafeMetadata(error.cause);
      console.error(metadata ? `${message} (${metadata})` : message);
    } else {
      console.error('Staged cutover failed or is locked. Inspect history and catalogs before retrying; credential details suppressed.');
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolvePath(process.argv[1])).href) await main();
