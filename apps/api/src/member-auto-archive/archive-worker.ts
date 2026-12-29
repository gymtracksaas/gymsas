import { createHash, timingSafeEqual } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { decideArchive, type ArchiveCandidate } from './archive-decision.js';

type Candidate = ArchiveCandidate & { organizationId: string; memberId: string };
type Decision = Pick<Candidate, 'organizationId' | 'memberId' | 'revision'> & ReturnType<typeof decideArchive>;

export type ArchiveBatch = (
  limit: number,
  decide: (members: readonly Candidate[], now: Date) => Decision[],
) => Promise<'busy' | 'drained' | 'more'>;

const batchSize = 25;
const runBudgetMs = 60_000;
const batchReserveMs = 15_000;

function planBatch(members: readonly Candidate[], now: Date): Decision[] {
  if (members.length > batchSize) throw new Error('Archive batch exceeds limit');
  return members.map((member) => ({
    organizationId: member.organizationId,
    memberId: member.memberId,
    revision: member.revision,
    ...decideArchive(member, now),
  }));
}

function digest(value: string) {
  return createHash('sha256').update(value).digest();
}

export async function runArchiveWorker(
  request: { method?: string; authorization?: string },
  secret: string | undefined,
  transact: ArchiveBatch,
) {
  if (request.method !== 'GET' || !secret || /\s/.test(secret) || !request.authorization ||
      !timingSafeEqual(digest(request.authorization), digest('Bearer ' + secret))) {
    return 'denied';
  }

  const deadline = performance.now() + runBudgetMs;
  while (performance.now() + batchReserveMs < deadline) {
    const result = await transact(batchSize, planBatch);
    if (result !== 'more') return result;
    if (performance.now() + batchReserveMs + 200 >= deadline) return 'pending';
    await pause(200);
  }
  return 'pending';
}
