import { CredentialGateService } from '../../src/auth/credential-gate.service.js';

/**
 * A no-gate double for HTTP suites that exercise unrelated boundaries.
 *
 * The credential gate itself is covered by `credential-gate.spec.ts`, the
 * credential onboarding HTTP suite and the real-PostgreSQL integration suite.
 * These doubles keep pre-existing route contracts testing what they were
 * written to test instead of every one of them re-proving the gate.
 */
export const allowAllCredentialGate = {
  evaluate: async () => ({ kind: 'allow' as const }),
  read: async () => null,
};

export function credentialGateProvider() {
  return { provide: CredentialGateService, useValue: allowAllCredentialGate };
}
