import { describe, expect, it } from 'vitest';
import { createStaffMember } from './staff-create.validation.js';

describe('createStaffMember', () => {
  const body = {
    displayName: ' Amina ',
    email: 'AMINA@example.test ',
    customRoleId: '10000000-0000-4000-8000-000000000001',
    siteIds: [
      '10000000-0000-4000-8000-000000000003',
      '10000000-0000-4000-8000-000000000002',
    ],
  };

  it('normalizes contact fields and accepts zero sites', () => {
    expect(createStaffMember({ ...body, siteIds: [] })).toMatchObject({
      displayName: 'Amina',
      email: 'amina@example.test',
      siteIds: [],
    });
  });

  it('preserves the email shape and applies the length limit before lowercasing', () => {
    const maxEmail = `${'A'.repeat(249)}İ@B.C`;
    for (const email of ['a@.b.c', 'a@b.c.', 'a@b..', maxEmail]) {
      expect(createStaffMember({ ...body, email: ` ${email} ` }).email).toBe(email.toLowerCase());
    }
    for (const email of ['@b.c', 'a@@b.c', 'a@.b', 'a@b.', 'a@bc', 'a@b.\u00a0c', `A${maxEmail}`]) {
      expect(() => createStaffMember({ ...body, email })).toThrow();
    }
  });

  it('accepts the cashier preset only with sites and without a custom role', () => {
    const preset = { displayName: body.displayName, email: body.email, siteIds: body.siteIds, rolePreset: 'cashier' };
    expect(createStaffMember(preset)).toMatchObject({ rolePreset: 'cashier', siteIds: [...body.siteIds].sort() });
    expect(() => createStaffMember({ ...preset, siteIds: [] })).toThrow();
    expect(() => createStaffMember({ ...preset, customRoleId: body.customRoleId })).toThrow();
    expect(() => createStaffMember({ ...preset, rolePreset: 'owner' })).toThrow();
  });

  it('sorts sites and rejects duplicate or extra authority fields', () => {
    expect(createStaffMember(body).siteIds).toEqual([...body.siteIds].sort());
    expect(() =>
      createStaffMember({
        ...body,
        siteIds: [body.siteIds[0], body.siteIds[0]],
      }),
    ).toThrow();
    expect(() => createStaffMember({ ...body, role: 'manager' })).toThrow();
  });
});
