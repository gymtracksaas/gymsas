import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import {
  archiveConnectionOptions,
  reportArchiveAlert,
  runArchiveJob,
  type ArchiveBatchStore,
} from '../database/archive-transactions.js';
import { processArchiveBatchDetailed, type ArchiveBatchSummary } from './archive-store.js';
import { archiveAuthorizationMatches } from './archive-worker.js';

export type ArchiveRunOutcome = 'drained' | 'pending' | 'busy';

@Injectable()
export class MemberAutoArchiveJobService {
  constructor(private readonly config: ConfigService) {}

  async run(request: { method?: string; authorization?: string }): Promise<{ outcome: ArchiveRunOutcome }> {
    if (this.config.get<unknown>('AUTO_ARCHIVE_ENABLED') !== 'true') {
      throw new CustomerDomainError('NOT_FOUND');
    }
    const secret = this.config.get<unknown>('CRON_SECRET');
    if (typeof secret !== 'string' || secret.length < 16 || /\s/.test(secret)) {
      throw new Error('Automatic archive is not configured');
    }
    if (request.method !== 'GET' || !archiveAuthorizationMatches(request.authorization, secret)) {
      throw new CustomerDomainError('UNAUTHENTICATED');
    }
    const rawConnection = this.config.get<unknown>('ARCHIVE_DATABASE_URL');
    if (typeof rawConnection !== 'string' || rawConnection.trim().length === 0) {
      throw new Error('Automatic archive is not configured');
    }
    const connection = rawConnection.trim();
    archiveConnectionOptions(connection);

    const startedAt = Date.now();
    let batches = 0;
    let noticed = 0;
    let archived = 0;
    let deferred = 0;
    let previousBatchAt: Date | null | undefined;
    let pending: ArchiveBatchSummary | null = null;
    let outcome: ArchiveRunOutcome | 'failed' = 'failed';
    const store: ArchiveBatchStore = {
      processBatch: async (tx, limit, decide) => {
        const summary = await processArchiveBatchDetailed(tx, limit, decide);
        pending = summary;
        return summary.outcome;
      },
      commitBatch: () => {
        const summary = pending;
        pending = null;
        return summary;
      },
      discardBatch: () => {
        pending = null;
      },
    };

    try {
      const result = await runArchiveJob(request, secret, connection, store, {
        onBatch: (summary) => {
          batches += 1;
          noticed += summary.noticed;
          archived += summary.archived;
          deferred += summary.deferred;
          if (previousBatchAt === undefined) previousBatchAt = summary.previousBatchAt;
        },
      });
      if (result === 'denied') throw new CustomerDomainError('UNAUTHENTICATED');
      outcome = result;
      const now = Date.now();
      const previousGapMs = previousBatchAt instanceof Date ? now - previousBatchAt.getTime() : null;
      if (previousGapMs !== null && previousGapMs > 30 * 60 * 60 * 1000) {
        await reportArchiveAlert(connection, 'missed');
      } else if (outcome === 'pending') {
        await reportArchiveAlert(connection, 'backlog');
      }
      return { outcome };
    } catch (error) {
      try {
        await reportArchiveAlert(connection, 'failed');
      } catch {}
      throw error;
    } finally {
      const finishedAt = Date.now();
      const gapHours = previousBatchAt instanceof Date
        ? Math.round(Math.max(0, finishedAt - previousBatchAt.getTime()) / 36_000) / 100
        : null;
      console.log(JSON.stringify({
        event: 'member_auto_archive_run',
        outcome,
        batches,
        noticed,
        archived,
        deferred,
        durationMs: finishedAt - startedAt,
        gapHours,
      }));
    }
  }
}
