export async function applySteps({ run, manual, verifyFiles }) {
  await run('scripts/db/run-cli.mjs', 'migration', 'list');
  await run('scripts/db/verify-state.mjs', 'before');
  await run('scripts/db/run-cli.mjs', 'db', 'push', '--dry-run', '--skip-vault');
  await run('scripts/db/verify-state.mjs', 'before');
  if (!manual) await run('scripts/ci/assert-current-head.mjs');
  verifyFiles();
  await run('scripts/db/run-cli.mjs', 'db', 'push', '--yes', '--skip-vault');
  await run('scripts/db/run-cli.mjs', 'migration', 'list');
  await run('scripts/db/verify-state.mjs', 'after');
}
