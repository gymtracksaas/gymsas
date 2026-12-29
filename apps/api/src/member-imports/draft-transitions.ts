import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';

export type DraftClaimOutcome =
  | { outcome: 'claimed'; draftId: string; siteId: string }
  | { outcome: 'expired' }
  | { outcome: 'cancelled' }
  | { outcome: 'conflict' }
  | { outcome: 'not_found' };

type DraftClaimRow = {
  id: string;
  siteId: string;
  status: string;
  expired: boolean;
};

export async function claimDraftForImport(
  tx: DatabaseTransaction,
  organizationId: string,
  draftId: string,
): Promise<DraftClaimOutcome> {
  const [draft] = await tx.execute<DraftClaimRow>(sql`
    SELECT id, site_id AS "siteId", status, (expires_at <= now()) AS expired
    FROM app.member_import_drafts
    WHERE organization_id = ${organizationId}::uuid AND id = ${draftId}::uuid
    FOR UPDATE
  `);
  if (!draft) {
    const [cancelled] = await tx.execute<{ id: string }>(sql`
      SELECT id FROM private.audit_events
      WHERE organization_id = ${organizationId}::uuid
        AND resource_type = 'member_import'
        AND resource_id = ${draftId}::uuid
        AND event_type = 'member_import.cancelled'
        AND history_category IS NOT NULL
      LIMIT 1
    `);
    return { outcome: cancelled ? 'cancelled' : 'not_found' };
  }
  if (draft.status !== 'draft') {
    return { outcome: 'conflict' };
  }
  if (draft.expired) {
    await tx.execute(sql`
      DELETE FROM app.member_import_drafts
      WHERE organization_id = ${organizationId}::uuid AND id = ${draftId}::uuid AND status = 'draft'
    `);
    return { outcome: 'expired' };
  }
  const [claimed] = await tx.execute<{ id: string }>(sql`
    UPDATE app.member_import_drafts
    SET status = 'importing', updated_at = now()
    WHERE organization_id = ${organizationId}::uuid AND id = ${draftId}::uuid AND status = 'draft'
    RETURNING id
  `);
  if (!claimed) return { outcome: 'conflict' };
  return { outcome: 'claimed', draftId: draft.id, siteId: draft.siteId };
}
