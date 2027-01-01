import { describe, expect, it } from 'vitest';
import { memberAnswerInput } from './member-answers.service.js';
const id = '00000000-0000-4000-8000-000000000001';
describe('member answer validation', () => {
  it('accepts a factual note and requires no departure reason', () =>
    expect(
      memberAnswerInput({
        id,
        answer: 'not_returning',
        note: '  Déménagement  ',
        confirmArchive: true,
      }),
    ).toMatchObject({
      id,
      answer: 'not_returning',
      reason: null,
      note: 'Déménagement',
      archive: true,
    }));
  it.each([
    { id, answer: 'will_pay', reason: 'moved' },
    { id, answer: 'not_returning', reason: 'unknown' },
    { id, answer: 'returns_soon', note: 'x'.repeat(501) },
    { id, answer: 'not_returning', confirmArchive: 'yes' },
    { id, answer: 'will_pay', amount: 200 },
  ])('refuses invalid or financial fields', (body) =>
    expect(() => memberAnswerInput(body)).toThrow(),
  );
});
