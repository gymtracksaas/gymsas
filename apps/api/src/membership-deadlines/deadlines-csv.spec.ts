import { describe, expect, it } from 'vitest';
import { deadlinesCsvChunks } from './deadlines-csv.js';
import type { DeadlineFilters } from './deadline-views.js';
import type { DeadlineRow } from './membership-deadlines.service.js';

const row: DeadlineRow = {
  membershipId: 'membership',
  periodId: null,
  name: 'Équipe',
  firstName: 'Équipe',
  memberNumber: 'GT-000123',
  memberCode: '124',
  phone: '+212600000000',
  site: 'Site',
  plan: 'Formule',
  planId: 'plan-1',
  date: '2026-11-23',
  paymentState: 'review',
  imported: false,
  memberId: 'member-1',
  siteId: 'site-1',
  amountMinor: null,
};

function deadlinesCsv(rows: DeadlineRow[], view: DeadlineFilters['view'] = 'upcoming') {
  return [...deadlinesCsvChunks(rows, view)].join('');
}

describe('deadlines CSV', () => {
  it.each([' =1+2', '+1', '-1', '@SUM(A1)', '\ttext', '＝1'])(
    'neutralizes the formula prefix in %j',
    (name) => {
      expect(deadlinesCsv([{ ...row, name }])).toContain(`\r\n"'${name}";"124";`);
    },
  );

  it.each([
    ['paid', 'Payé'],
    ['unpaid', 'À payer'],
    ['overdue', 'En retard'],
    ['exempt', 'Exonéré'],
    ['review', 'À vérifier'],
  ] as const)('exports the French label for %s', (paymentState, label) => {
    expect(deadlinesCsv([{ ...row, paymentState }])).toContain(`;"${label}"\r\n`);
  });

  it('exports the imported coverage label only for a reviewed imported row', () => {
    expect(deadlinesCsv([{ ...row, imported: true }])).toContain(';"Repris de votre ancien fichier"\r\n');
    expect(deadlinesCsv([{ ...row, imported: true, paymentState: 'paid' }])).toContain(';"Payé"\r\n');
    expect(deadlinesCsv([{ ...row, imported: true, paymentState: 'unpaid' }])).toContain(';"À payer"\r\n');
  });

  it.each([
    ['today', "Fin d'abonnement"],
    ['upcoming', "Fin d'abonnement"],
    ['expired', "Fin d'abonnement"],
    ['overdue', 'Paiement dû le'],
    ['renewal', "Fin d'abonnement"],
  ] as const)('uses the view-specific date header for %s (non-empty and empty)', (view, dateHeader) => {
    const expectedHeader = `\uFEFF"Nom complet";"Matricule";"Site";"Formule";"${dateHeader}";"Règlement"\r\n`;
    expect(deadlinesCsv([], view)).toBe(expectedHeader);
    expect(deadlinesCsv([row], view).startsWith(expectedHeader)).toBe(true);
  });

  it('exports the amount and the days late of each unpaid period, never a negative number of days', () => {
    const owed = (daysPast: number, amountMinor: string): DeadlineRow => ({ ...row, paymentState: 'unpaid', daysPast, amountMinor });
    expect(deadlinesCsv([owed(3, '20005'), owed(0, '900'), owed(-4, '125000')], 'unpaid')).toBe(
      '\uFEFF"Nom complet";"Matricule";"Site";"Formule";"Paiement dû le";"Montant (MAD)";"Jours de retard"\r\n' +
      '"Équipe";"124";"Site";"Formule";"2026-11-23";"200,05";"3"\r\n' +
      '"Équipe";"124";"Site";"Formule";"2026-11-23";"9,00";"0"\r\n' +
      '"Équipe";"124";"Site";"Formule";"2026-11-23";"1250,00";"0"\r\n',
    );
  });

  it('quotes embedded delimiters, quotes and line breaks and exports only display columns', () => {
    expect(deadlinesCsv([{ ...row, name: 'Équipe; "A"\nB' }], 'upcoming')).toBe(
      '\uFEFF"Nom complet";"Matricule";"Site";"Formule";"Fin d\'abonnement";"Règlement"\r\n' +
      '"Équipe; ""A""\nB";"124";"Site";"Formule";"2026-11-23";"À vérifier"\r\n',
    );
  });

  it('exports the short code while the row keeps its GT number', () => {
    expect(deadlinesCsv([row])).not.toContain(row.memberNumber);
  });

  it('exports an empty plan cell when the plan is not readable', () => {
    expect(deadlinesCsv([{ ...row, plan: null }])).toContain(
      ';"124";"Site";"";"2026-11-23";',
    );
  });
});
