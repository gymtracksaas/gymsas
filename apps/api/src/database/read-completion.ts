import { AsyncLocalStorage } from 'node:async_hooks';

import type { DatabaseTransaction } from './database.service.js';

type ReadCompletion = (tx: DatabaseTransaction) => Promise<void>;

const completions = new AsyncLocalStorage<ReadCompletion>();

export function runWithReadCompletion<T>(complete: ReadCompletion, run: () => T): T {
  return completions.run(complete, run);
}

export async function completeIdentityRead(tx: DatabaseTransaction): Promise<void> {
  await completions.getStore()?.(tx);
}
