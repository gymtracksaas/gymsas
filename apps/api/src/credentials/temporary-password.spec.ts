import {
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  TEMPORARY_PASSWORD_ALPHABET,
  TEMPORARY_PASSWORD_LENGTH,
  generateTemporaryPassword,
  isAcceptableNewPassword,
} from './temporary-password.js';

describe('the initial credential generator', () => {
  it('produces at least 16 cryptographically random alphanumerics', () => {
    const values = new Set<string>();
    for (let index = 0; index < 200; index += 1) {
      const password = generateTemporaryPassword();
      expect(password).toHaveLength(TEMPORARY_PASSWORD_LENGTH);
      expect(password.length).toBeGreaterThanOrEqual(16);
      for (const char of password) {
        expect(TEMPORARY_PASSWORD_ALPHABET).toContain(char);
      }
      expect(password).toMatch(/[a-z]/);
      expect(password).toMatch(/[A-Z]/);
      expect(password).toMatch(/[0-9]/);
      values.add(password);
    }
    // 200 draws from ~119 bits must all differ.
    expect(values.size).toBe(200);
  });

  it('bounds a user-chosen replacement password without inventing a stricter policy', () => {
    expect(isAcceptableNewPassword('short')).toBe(false);
    expect(isAcceptableNewPassword(' '.repeat(12))).toBe(false);
    expect(isAcceptableNewPassword('x'.repeat(MIN_PASSWORD_LENGTH - 1))).toBe(false);
    expect(isAcceptableNewPassword('x'.repeat(MIN_PASSWORD_LENGTH))).toBe(true);
    expect(isAcceptableNewPassword('x'.repeat(MAX_PASSWORD_LENGTH))).toBe(true);
    expect(isAcceptableNewPassword('x'.repeat(MAX_PASSWORD_LENGTH + 1))).toBe(false);
    expect(isAcceptableNewPassword(undefined)).toBe(false);
    expect(isAcceptableNewPassword({ password: 'x'.repeat(20) })).toBe(false);
  });
});
