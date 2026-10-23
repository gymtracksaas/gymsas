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
