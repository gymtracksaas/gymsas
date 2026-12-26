import { spawnSync } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const TWO_WORKER_MEMORY = 2 ** 31;

export function testWorkers(processors, memory) {
  const nodeDefault = Math.max(1, processors - 1);
  return processors > 1 && memory > TWO_WORKER_MEMORY ? Math.max(2, nodeDefault) : nodeDefault;
}

function main(argv) {
  const workers = testWorkers(availableParallelism(), process.availableMemory());
  const result = spawnSync(process.execPath, ['--test', `--test-concurrency=${workers}`, ...argv], { stdio: 'inherit' });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
