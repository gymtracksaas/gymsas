import { ConfigService } from '@nestjs/config';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseTransaction } from '../database/database.service.js';
import { requeueMembersForAutoArchive } from './requeue.js';

const organizationId = '11111111-1111-4111-8111-111111111111';
const first = '22222222-2222-4222-8222-222222222222';
const second = '33333333-3333-4333-8333-333333333333';

function transaction() {
  const execute = vi.fn(async (..._args: unknown[]) => []);
  return { tx: { execute } as unknown as DatabaseTransaction, execute };
}

describe('automatic archive requeue hook', () => {
  it('issues no statement while the feature is off', async () => {
    for (const config of [undefined, new ConfigService({ AUTO_ARCHIVE_ENABLED: 'false' }),
      new ConfigService({ AUTO_ARCHIVE_ENABLED: 'TRUE' }), new ConfigService({})]) {
      const { tx, execute } = transaction();
      await requeueMembersForAutoArchive(tx, config, organizationId, [first]);
      expect(execute).not.toHaveBeenCalled();
    }
  });

  it('issues one deduplicated statement in the same transaction when on', async () => {
    const { tx, execute } = transaction();
    await requeueMembersForAutoArchive(
      tx,
      new ConfigService({ AUTO_ARCHIVE_ENABLED: 'true' }),
      organizationId,
      [first, second, first],
    );
    expect(execute).toHaveBeenCalledTimes(1);
    const query = execute.mock.calls[0]?.[0] as { queryChunks?: unknown[] } | undefined;
    expect(JSON.stringify(query?.queryChunks)).toContain('requeue_member_auto_archive');
    expect(JSON.stringify(query?.queryChunks)).toContain(`${first},${second}`);
  });

  it('does nothing for an empty member list', async () => {
    const { tx, execute } = transaction();
    await requeueMembersForAutoArchive(
      tx,
      new ConfigService({ AUTO_ARCHIVE_ENABLED: 'true' }),
      organizationId,
      [],
    );
    expect(execute).not.toHaveBeenCalled();
  });
});
