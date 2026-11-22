import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const PG17_DEFAULT_BIN = '/usr/lib/postgresql/17/bin';
const generator = fileURLToPath(new URL('./regenerate-candidate-catalogs.mjs', import.meta.url));

export function localPostgres17Bin(env = process.env, run = execFileSync) {
  const pgBin = env.GYMTRACK_TEST_PG_BIN ?? PG17_DEFAULT_BIN;
  try {
    return run(`${pgBin}/postgres`, ['--version'], { encoding: 'utf8' }).includes(' 17.') ? pgBin : null;
  } catch {
    return null;
  }
}

export function generateCandidateCatalogs(node = process.execPath, run = execFileSync) {
  run(node, [generator], { stdio: 'inherit' });
}
