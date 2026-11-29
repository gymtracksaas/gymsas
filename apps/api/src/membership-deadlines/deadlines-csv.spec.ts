import { describe, expect, it } from 'vitest';
import { deadlinesCsvChunks } from './deadlines-csv.js';
import type { DeadlineRow } from './membership-deadlines.service.js';

const row: DeadlineRow = {
  membershipId: 'membership',
  periodId: null,
  name: 'Équipe',
  memberNumber: 'GT-000123',
  phone: '+212600000000',
  site: 'Site',
  plan: 'Formule',
  planId: 'plan-1',
  date: '2026-11-23',
  paymentState: 'review',
};

function deadlinesCsv(rows: DeadlineRow[]) {
  return [...deadlinesCsvChunks(rows)].join('');
}

describe('deadlines CSV', () => {
  it.each([' =1+2', '+1', '-1', '@SUM(A1)', '\ttext', '＝1'])(
    'neutralizes the formula prefix in %j',
    (name) => {
      expect(deadlinesCsv([{ ...row, name }])).toContain(`\r\n"'${name}";"GT-000123";`);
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

  it('quotes embedded delimiters, quotes and line breaks and exports only display columns', () => {
    expect(deadlinesCsv([{ ...row, name: 'Équipe; "A"\nB' }])).toBe(
      '\uFEFF"Nom complet";"Matricule";"Site";"Formule";"Échéance";"Règlement"\r\n' +
      '"Équipe; ""A""\nB";"GT-000123";"Site";"Formule";"2026-11-23";"À vérifier"\r\n',
    );
  });

  it('exports an empty plan cell when the plan is not readable', () => {
    expect(deadlinesCsv([{ ...row, plan: null }])).toContain(
      ';"GT-000123";"Site";"";"2026-11-23";',
    );
  });
});
