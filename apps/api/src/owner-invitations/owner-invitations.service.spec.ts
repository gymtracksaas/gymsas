import { BadRequestException } from '@nestjs/common';
import { normalizeInvitationEmail, isPendingInvitation } from './owner-invitations.service.js';

describe('Owner invitation input contract', () => {
  it('accepts a normal valid email address', () => {
    expect(normalizeInvitationEmail('owner@example.com')).toBe(
      'owner@example.com',
    );
  });

  it('trims and lowercases a valid target address before storage', () => {
    expect(normalizeInvitationEmail('  OWNER@Example.COM  ')).toBe(
      'owner@example.com',
    );
  });

  it.each([
    null,
    42,
    '',
    'ownerexample.com',
    'owner@@example.com',
    '@example.com',
    'owner@',
    'owner@example',
    'owner@example.',
    'owner name@example.com',
    'x'.repeat(244) + '@example.com',
  ])('rejects invalid email %s', (email) => {
    expect(() => normalizeInvitationEmail(email)).toThrow(
      new BadRequestException('Invalid email'),
    );
  });

  it('considers only unconsumed, unrevoked, unexpired invitations pending', () => {
    const now = new Date('2026-10-02T00:00:00.000Z');
    const base = {
      consumedAt: null,
      revokedAt: null,
      expiresAt: new Date(now.getTime() + 1),
    };
    expect(isPendingInvitation(base, now)).toBe(true);
    expect(isPendingInvitation({ ...base, expiresAt: now }, now)).toBe(false);
    expect(isPendingInvitation({ ...base, consumedAt: now }, now)).toBe(false);
    expect(isPendingInvitation({ ...base, revokedAt: now }, now)).toBe(false);
  });
});
