import { adminApproveBody } from './admin-approval.validation.js';

describe('the approval request body', () => {
  it('accepts exactly one decision version', () => {
    expect(adminApproveBody({ decisionVersion: 0 })).toEqual({ decisionVersion: 0 });
    expect(adminApproveBody({ decisionVersion: 7 })).toEqual({ decisionVersion: 7 });
  });

  it('rejects a body that carries anything else', () => {
    for (const body of [
      undefined,
      null,
      'decisionVersion',
      3,
      [],
      {},
      { expectedDecisionVersion: 0 },
      { decisionVersion: 0, expectedDecisionVersion: 0 },
      { decisionVersion: 0, organizationId: '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d' },
      { decisionVersion: 0, role: 'owner' },
      { decisionVersion: 0, status: 'approved' },
      { decisionVersion: 0, authUserId: '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d' },
      { decisionVersion: 0, siteName: 'Casa' },
    ]) {
      expect(() => adminApproveBody(body)).toThrow();
    }
  });

  it('rejects a decision version that is not a nonnegative safe integer', () => {
    for (const version of ['0', -1, 1.5, null, [0], { value: 0 }, Number.NaN]) {
      expect(() => adminApproveBody({ decisionVersion: version })).toThrow();
    }
  });
});
