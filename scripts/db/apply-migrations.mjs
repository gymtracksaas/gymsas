import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { assertWriteContext } from './write-context.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';
import { verifyLocalMigrations } from './verify-state.mjs';
import { applySteps } from './apply-steps.mjs';
import { withMigrationLock } from './migration-lock.mjs';

function run(file, ...args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...args], { stdio: 'inherit' });
    child.once('error', () => reject(new Error('Migration subprocess could not start.')));
    child.once('exit', code => code === 0 ? resolve() : reject(new Error('Migration step failed; inspect the database before retrying.')));
  });
}

const target = process.argv[2];
const manual = process.env.GYMTRACK_MANUAL_DEV === 'confirmed' && !process.env.CI;
let sql;
try {
  assertWriteContext(target);
  verifyMigrationTarget(target);
  verifyLocalMigrations();
  const manifest = readFileSync('supabase/migrations/manifest.json', 'utf8');
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  sql = require('postgres')(process.env.MIGRATION_DATABASE_URL, {
    ssl: 'require', prepare: false, max: 1, connect_timeout: 15, idle_timeout: 0, onnotice: () => {},
  });
  // The same session holds the lock throughout local and CI application.
  await withMigrationLock(sql, async () => {
    await applySteps({ run, manual, verifyFiles() {
      verifyLocalMigrations();
      if (manifest !== readFileSync('supabase/migrations/manifest.json', 'utf8')) throw new Error('Migration set changed during preparation.');
    } });
    if (manual) {
      writeFileSync('migration-dev-receipt.json', JSON.stringify({
        environment: target, status: 'success', completedAt: new Date().toISOString(),
        migrations: JSON.parse(manifest),
      }, null, 2) + '\n');
    }
  });
} catch {
  console.error('Migration application failed or is locked. Inspect history and catalogs before retrying; credential details suppressed.');
  process.exitCode = 1;
} finally {
  if (sql) await sql.end({ timeout: 5 });
}
