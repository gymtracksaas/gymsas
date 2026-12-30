import { describe, expect, it } from 'vitest';

import { historyEntry, type HistoryRow } from './gym-history.mapper.js';

const memberId = '11111111-1111-4111-8111-111111111111';
const siteId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function row(overrides: Partial<HistoryRow> = {}): HistoryRow {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    action: 'member.updated',
    category: 'member',
    createdAt: '2026-12-28T10:00:00.000Z',
    siteId,
    actorAuthUserId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    actorName: 'Karim Alaoui',
    actorKnown: true,
    resourceType: 'member',
    resourceId: memberId,
    metadata: {},
    personal: null,
    memberId,
    memberCode: 124,
    liveMemberCode: 124,
    memberName: 'Sara Test',
    memberAvailable: true,
    targetName: 'Sara Test',
    ...overrides,
  };
}

const roleRow = (metadata: unknown, action = 'staff_role.permissions_updated') => row({
  action, category: 'role', resourceType: 'staff_role', memberId: null, metadata, targetName: null,
});

describe('gym history mapper', () => {
  it('joins recorded changes and personal values in a fixed order', () => {
    expect(historyEntry(row({
      metadata: { changes: { status: { from: 'active', to: 'inactive' } }, fields: ['phone', 'firstName'], secret: 'hidden' },
      personal: { phone: { from: null, to: '+212600000002' }, firstName: { from: 'Sarah', to: 'Sara' } },
    }))).toEqual({
      id: '22222222-2222-4222-8222-222222222222',
      action: 'member.updated',
      category: 'member',
      createdAt: '2026-12-28T10:00:00.000Z',
      siteId,
      actor: { authUserId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Karim Alaoui' },
      member: { id: memberId, code: '124', name: 'Sara Test', available: true },
      target: { type: 'member', id: memberId, name: 'Sara Test' },
      membershipId: null,
      amountMinor: null,
      reason: null,
      changes: [
        { field: 'firstName', from: 'Sarah', to: 'Sara' },
        { field: 'phone', from: null, to: '+212600000002' },
        { field: 'status', from: 'active', to: 'inactive' },
      ],
      erasedFields: [],
      permissions: null,
      sites: null,
      duplicateCodes: [],
      membershipTerms: null,
      messageText: null,
      importSummary: null,
      importResult: null,
      importUndo: null,
      coverageBatch: null,
    });
  });

  it('keeps the line, its code and the field names once the values are erased', () => {
    expect(historyEntry(row({
      metadata: { fields: ['phone', 'reason', 'unknown'] }, personal: null,
      liveMemberCode: null, memberName: null, memberAvailable: false, targetName: null,
    }))).toMatchObject({
      member: { id: memberId, code: '124', name: null, available: false },
      target: { name: null },
      changes: [],
      erasedFields: ['phone', 'reason'],
    });
  });

  it('uses the live code for an old line and null when nothing is known', () => {
    expect(historyEntry(row({ memberCode: null }))?.member?.code).toBe('124');
    expect(historyEntry(row({ memberCode: null, liveMemberCode: null }))?.member?.code).toBeNull();
  });

  it('shows a reversal with its amount, membership and reason', () => {
    const membershipId = '33333333-3333-4333-8333-333333333333';
    expect(historyEntry(row({
      action: 'payment.reverse', category: 'payment', resourceType: 'payment', targetName: null,
      metadata: { amountMinor: '20000', membershipId, fields: ['reason'] }, personal: { reason: 'Erreur' },
    }))).toMatchObject({ amountMinor: '20000', membershipId, reason: 'Erreur', erasedFields: [], changes: [] });
  });

  it.each([null, 'text', [], { changes: 'x', fields: 3, permissions: {}, addedSiteIds: 'x', amountMinor: -1, membershipId: 'x', name: 4 },
    { changes: { status: 'active', price: { from: 1, to: '2' }, planName: { to: 'x' } } }])(
    'reads malformed metadata %j as empty values', (metadata) => {
      expect(historyEntry(row({ metadata, personal: 'text' }))).toMatchObject({
        changes: [], erasedFields: [], permissions: null, sites: null, amountMinor: null, membershipId: null, reason: null,
      });
    },
  );

  it('compares role permissions and leaves an old edit without them', () => {
    expect(historyEntry(roleRow({ permissions: ['members.read', 'plans.read'] }, 'staff_role.created'))?.permissions)
      .toEqual({ added: ['members.read', 'plans.read'], removed: [] });
    expect(historyEntry(roleRow({
      permissions: ['plans.read'], previousPermissions: ['members.read'], name: 'Accueil',
    }))).toMatchObject({
      permissions: { added: ['plans.read'], removed: ['members.read'] }, target: { type: 'staff_role', name: 'Accueil' }, member: null,
    });
    expect(historyEntry(roleRow({ permissions: ['plans.read'] }))?.permissions).toBeNull();
  });

  it('shows a role and site reassignment', () => {
    const staff = { category: 'staff', resourceType: 'staff_membership', memberId: null } as const;
    expect(historyEntry(row({
      ...staff,
      metadata: { fromRoleName: 'Accueil', toRoleName: 'Caissier', addedSiteIds: [siteId, 'x'], removedSiteIds: [] },
    }))).toMatchObject({
      changes: [{ field: 'roleName', from: 'Accueil', to: 'Caissier' }],
      sites: { addedIds: [siteId], removedIds: [] },
    });
    expect(historyEntry(row({ ...staff, metadata: { fromRoleName: 'Accueil', toRoleName: 'Accueil' } }))?.changes).toEqual([]);
  });

  it('shows at most five codes of the confirmed duplicates and nothing else', () => {
    const line = (duplicateCodes: unknown) =>
      historyEntry(row({ action: 'member.duplicate_confirmed', metadata: { duplicateCodes } }))?.duplicateCodes;
    expect(line(['100', '124'])).toEqual(['100', '124']);
    expect(line(['100', 'Karim', 124, '', null, '099'])).toEqual(['100']);
    expect(line(['100', '101', '102', '103', '104', '105'])).toEqual(['100', '101', '102', '103', '104']);
    expect(line('124')).toEqual([]);
  });

  it('shows the plan, price and dates of an unpaid membership, and nothing that does not fit', () => {
    const line = (action: string, metadata: unknown) => historyEntry(row({
      action, category: 'membership', resourceType: 'membership', resourceId: siteId, metadata, personal: { reason: 'Erreur' },
    }));
    const terms = { planName: 'Mensuel', priceMinor: '20000', startDate: '2026-12-01', endDate: '2026-12-31' };
    expect(line('membership.recorded_unpaid', terms)?.membershipTerms).toEqual(terms);
    expect(line('membership.unpaid_cancelled', { ...terms, pin: '1234' })).toMatchObject({ membershipTerms: terms, reason: 'Erreur' });
    expect(line('membership.payment_cancelled', terms)?.membershipTerms).toEqual(terms);
    for (const metadata of [null, {}, { ...terms, priceMinor: 200 }, { ...terms, startDate: 'demain' }, { ...terms, planName: '' }]) {
      expect(line('membership.recorded_unpaid', metadata)?.membershipTerms).toBeNull();
    }
  });

  it('names the changed message and language, and never its text', () => {
    const line = (metadata: unknown, resourceType = 'message_texts') => historyEntry(row({
      action: 'settings.message_text_updated', category: 'settings', resourceType, memberId: null, targetName: null, metadata,
    }));
    const entry = line({ message: 'ending', language: 'darija', body: 'Salam {prenom}' });
    expect(entry).toMatchObject({ target: { type: 'message_texts', name: null }, messageText: { message: 'ending', language: 'darija' } });
    expect(JSON.stringify(entry)).not.toContain('Salam');
    for (const metadata of [null, {}, { message: 'ending' }, { message: 'insurance', language: 'fr' }, { message: 'ending', language: 'ar' }]) {
      expect(line(metadata)?.messageText).toBeNull();
    }
    expect(line({ message: 'ending', language: 'fr' }, 'cash_settings')?.messageText).toBeNull();
  });

  it('shows only the row counts of a cancelled import', () => {
    const summary = { totalRows: 200, readyRows: 185, duplicateRows: 8, errorRows: 4, skippedRows: 3, correctedRows: 2 };
    const entry = historyEntry(row({
      action: 'member_import.cancelled', resourceType: 'member_import', resourceId: siteId,
      memberId: null, memberCode: null, liveMemberCode: null, memberName: null,
      targetName: null, metadata: { ...summary, fullName: 'Amina', phone: '+212600000001' },
    }));
    expect(entry).toMatchObject({
      action: 'member_import.cancelled',
      target: { type: 'member_import', id: siteId, name: null },
      member: null, importSummary: summary,
    });
    expect(JSON.stringify(entry)).not.toContain('Amina');
    for (const metadata of [null, {}, { ...summary, totalRows: '200' }, { ...summary, errorRows: -1 },
      { ...summary, skippedRows: 2.5 }, { ...summary, correctedRows: 100001 }]) {
      expect(historyEntry(row({
        action: 'member_import.cancelled', resourceType: 'member_import', resourceId: siteId,
        memberId: null, metadata,
      }))?.importSummary).toBeNull();
    }
  });

  it('shows only the row counts of a completed import', () => {
    const result = { imported: 185, refused: 7, skipped: 3, waiting: 0 };
    const entry = historyEntry(row({
      action: 'member_import.imported', resourceType: 'member_import', resourceId: siteId,
      memberId: null, memberCode: null, liveMemberCode: null, memberName: null,
      targetName: null, metadata: { ...result, fullName: 'Amina', phone: '+212600000001' },
    }));
    expect(entry).toMatchObject({
      action: 'member_import.imported',
      target: { type: 'member_import', id: siteId, name: null },
      member: null, importSummary: null, importResult: result,
    });
    expect(JSON.stringify(entry)).not.toContain('Amina');
    for (const metadata of [null, {}, { ...result, imported: '185' }, { ...result, refused: -1 },
      { ...result, skipped: 2.5 }, { ...result, waiting: 100001 }]) {
      expect(historyEntry(row({
        action: 'member_import.imported', resourceType: 'member_import', resourceId: siteId,
        memberId: null, metadata,
      }))?.importResult).toBeNull();
    }
  });

  it('shows only the removed and kept counts of an undone import', () => {
    const undo = { removed: 190, kept: 10 };
    const entry = historyEntry(row({
      action: 'member_import.undone', resourceType: 'member_import', resourceId: siteId,
      memberId: null, memberCode: null, liveMemberCode: null, memberName: null,
      targetName: null, metadata: { ...undo, fullName: 'Amina', phone: '+212600000001' },
    }));
    expect(entry).toMatchObject({
      action: 'member_import.undone',
      target: { type: 'member_import', id: siteId, name: null },
      member: null, importSummary: null, importResult: null, importUndo: undo,
    });
    expect(JSON.stringify(entry)).not.toContain('Amina');
    for (const metadata of [null, {}, { ...undo, removed: '190' }, { ...undo, kept: -1 },
      { ...undo, removed: 2.5 }, { ...undo, kept: 100001 }]) {
      expect(historyEntry(row({
        action: 'member_import.undone', resourceType: 'member_import', resourceId: siteId,
        memberId: null, metadata,
      }))?.importUndo).toBeNull();
    }
    expect(historyEntry(row({
      action: 'member_import.undone', resourceType: 'member',
    }))?.importUndo).toBeNull();
  });

  it('shows the plan, end date and member count of a bulk coverage action', () => {
    const batch = { planName: 'Mensuel', endDate: '2027-04-30', count: 37 };
    const line = (metadata: unknown) => historyEntry(row({
      action: 'membership.coverage_assigned', category: 'membership', resourceType: 'membership_plan',
      resourceId: siteId, memberId: null, memberCode: null, liveMemberCode: null, memberName: null,
      targetName: 'Mensuel', metadata,
    }));
    expect(line(batch)).toMatchObject({
      action: 'membership.coverage_assigned',
      target: { type: 'membership_plan', id: siteId, name: 'Mensuel' },
      member: null,
      membershipTerms: null,
      coverageBatch: batch,
    });
    for (const metadata of [
      null, {}, { ...batch, planName: '' }, { ...batch, endDate: 'demain' }, { ...batch, count: 0 },
      { ...batch, count: 501 }, { ...batch, count: 2.5 }, { ...batch, count: '37' },
    ]) {
      expect(line(metadata)?.coverageBatch).toBeNull();
    }
    expect(historyEntry(row({ action: 'membership.updated', resourceType: 'membership_plan', resourceId: siteId, metadata: batch }))
      ?.coverageBatch).toBeNull();
  });

  it('shows automatic archive and keep lines', () => {
    const automatic = row({
      action: 'member.auto_archived', category: 'member', actorAuthUserId: null, actorName: null,
      actorKnown: false, resourceType: 'member', metadata: {},
    });
    expect(historyEntry(automatic)).toMatchObject({
      action: 'member.auto_archived', category: 'member', actor: null,
      member: { id: memberId, code: '124', name: 'Sara Test', available: true },
      target: { type: 'member', id: memberId, name: 'Sara Test' },
      changes: [], reason: null,
    });
    const kept = row({
      action: 'member.auto_archive_kept', category: 'member', metadata: { keptUntil: '2027-12-24' },
    });
    expect(historyEntry(kept)).toMatchObject({
      action: 'member.auto_archive_kept', category: 'member',
      actor: { authUserId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'Karim Alaoui' },
      member: { id: memberId, code: '124' }, target: { type: 'member', id: memberId },
    });
    expect(historyEntry(kept)?.changes).toEqual([]);
  });

  it('drops a line whose target cannot be shown', () => {
    expect(historyEntry(row({ resourceType: 'credential_gate' }))).toBeNull();
    expect(historyEntry(row({ resourceId: null }))).toBeNull();
  });
});
