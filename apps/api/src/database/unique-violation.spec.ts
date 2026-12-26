import { isUniqueViolation, pgConstraint } from './unique-violation.js';

it('uses the first database code and preserves both constraint formats', () => {
  const cause = { code: '23505', constraint_name: 'owner_index' };
  expect(isUniqueViolation(new Error('wrapped', { cause }))).toBe(true);
  expect(isUniqueViolation({ code: '23503', cause })).toBe(false);
  expect(pgConstraint({ cause })).toBe('owner_index');
  expect(pgConstraint({ constraint: 'outer', cause })).toBe('outer');
});

it('stops at repeated causes without inferring conflicts from messages', () => {
  const error = new Error('23505');
  error.cause = { cause: error };
  expect(isUniqueViolation(error)).toBe(false);
  expect(pgConstraint(error)).toBeUndefined();
});
