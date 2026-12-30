import { describe, expect, it } from 'vitest';
import type { HistoryRow } from '../gym-history/gym-history.mapper.js';
import { dirhams, historyCells, historyColumns } from './history-file.js';

const memberId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const siteId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const siteNames = new Map([[siteId, 'Centre']]);
const row: HistoryRow = {
  id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', action: 'member.updated', category: 'member', createdAt: '2026-12-29T10:20:30.000Z',
  siteId, actorAuthUserId: memberId, actorName: 'Karim', actorKnown: true, resourceType: 'member', resourceId: memberId,
  metadata: { changes: { status: { from: 'active', to: 'inactive' } } }, personal: null,
  memberId, memberCode: 100, liveMemberCode: 100, memberName: 'Sara Test', memberAvailable: true, targetName: null,
};
const cells = (change: Partial<HistoryRow>) => {
  const line = historyCells({ ...row, ...change }, siteNames);
  return line && Object.fromEntries(historyColumns.map((column, index) => [column, line[index]]));
};

describe('history file', () => {
  it('writes who changed what in French', () => {
    expect(cells({})).toEqual({
      'Date (UTC)': '2026-12-29T10:20:30.000Z', 'Catégorie': 'Membres', 'Action': 'Fiche modifiée', 'Fait par': 'Karim', 'Site': 'Centre',
      'Matricule': '100', 'Nom complet': 'Sara Test', 'Élément': '', 'Montant (MAD)': '', 'Détails': 'Statut : active → inactive',
    });
  });

  it('names the sites of a change and keeps an action without a label', () => {
    expect(cells({ action: 'staff.assignment_changed', metadata: { addedSiteIds: [siteId], removedSiteIds: [memberId] } }))
      .toMatchObject({ 'Action': 'Accès modifié', 'Détails': 'Sites ajoutés : Centre ; Sites retirés : Site inconnu' });
    expect(cells({ action: 'member.later_action', metadata: {} })).toMatchObject({ 'Action': 'member.later_action' });
  });

  it('labels an import prepared by GymTrack', () => {
    expect(cells({
      action: 'member_import.prepared', resourceType: 'member_import', resourceId: siteId,
      memberId: null, memberCode: null, liveMemberCode: null, memberName: null, targetName: null,
    })).toMatchObject({ 'Catégorie': 'Membres', 'Action': 'Import préparé par GymTrack' });
  });

  it('labels an undone import with its removed and kept counts', () => {
    expect(cells({
      action: 'member_import.undone', resourceType: 'member_import', resourceId: siteId,
      memberId: null, memberCode: null, liveMemberCode: null, memberName: null, targetName: null,
      metadata: { removed: 190, kept: 10 },
    })).toMatchObject({
      'Catégorie': 'Membres', 'Action': 'Import annulé',
      'Détails': 'Membres retirés : 190 ; Membres conservés : 10',
    });
  });

  it('labels an imported date correction with both dates', () => {
    expect(cells({
      action: 'membership.import_corrected', category: 'membership', resourceType: 'membership',
      resourceId: memberId, metadata: { membershipId: memberId, changes: { endDate: { from: '2026-12-31', to: '2027-01-31' } } },
    })).toMatchObject({
      'Catégorie': 'Abonnements', 'Action': 'Date reprise corrigée',
      'Détails': 'Fin : 2026-12-31 → 2027-01-31',
    });
  });

  it('labels a bulk coverage assignment with its plan, end date and count', () => {
    expect(cells({
      action: 'membership.coverage_assigned', category: 'membership', resourceType: 'membership_plan',
      resourceId: siteId, memberId: null, memberCode: null, liveMemberCode: null, memberName: null,
      targetName: 'Mensuel', metadata: { planName: 'Mensuel', endDate: '2027-04-30', count: 37 },
    })).toMatchObject({
      'Catégorie': 'Abonnements', 'Action': 'Formule donnée à plusieurs membres', 'Élément': 'Mensuel',
      'Détails': 'Formule : Mensuel ; Fin : 2027-04-30 ; Membres : 37',
    });
  });

  it('writes the change of an offer in French', () => {
    expect(cells({
      action: 'offer.updated', category: 'plan', resourceType: 'offer', resourceId: siteId,
      memberId: null, memberCode: null, liveMemberCode: null, memberName: null, targetName: null,
      metadata: { name: 'Rentrée', changes: {
        audience: { from: 'new', to: 'all' }, percentOff: { from: '20', to: null }, amountOff: { from: null, to: '50.00' },
      } },
    })).toMatchObject({
      'Catégorie': 'Formules', 'Action': 'Offre modifiée', 'Élément': 'Rentrée',
      'Détails': 'Pour : Nouveaux membres → Tous ; Réduction (MAD) : - → 50.00 ; Réduction (%) : 20 → -',
    });
  });

  it('names a changed personal field without its values', () => {
    const change = { from: '+212600000001', to: '+212600000002' };
    const line = cells({ metadata: { fields: ['phone', 'reason'] }, personal: { changes: { phone: change }, reason: 'Privé' } });
    expect(line).toMatchObject({ 'Détails': expect.stringContaining('Champs personnels modifiés : Téléphone') });
    expect(JSON.stringify(line)).not.toMatch(/\+212|Privé/);
  });

  it.each([['0', '0,00'], ['5', '0,05'], ['25000', '250,00'], ['100000050', '1000000,50']])('writes %s as %s', (minor, amount) => {
    expect(dirhams(minor)).toBe(amount);
  });
});
