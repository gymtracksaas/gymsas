import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import type { DatabaseService, DatabaseTransaction } from '../../src/database/database.service.js';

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
  isSessionActive: async () => true,
  read: async () => null,
  withAllowedIdentityRead: async (): Promise<never> => {
    throw new Error('A transaction-aware credential gate double is required');
  },
  withAllowedIdentityWrite: async (): Promise<never> => {
    throw new Error('A transaction-aware credential gate double is required');
  },
};

export function allowAllCredentialGateFor(database: DatabaseService) {
  return {
    evaluate: async () => ({ kind: 'allow' as const }),
    isSessionActive: async () => true,
    read: async () => null,
    withAllowedIdentityRead: async <T>(
      user: { id: string },
      work: (tx: DatabaseTransaction) => Promise<T>,
    ): Promise<T> => database.withIdentity(user.id, work),
    withAllowedIdentityWrite: async <T>(
      user: { id: string },
      work: (tx: DatabaseTransaction) => Promise<T>,
    ): Promise<T> => database.withIdentityWrite(user.id, work),
  };
}

export function credentialGateProvider() {
  return { provide: CredentialGateService, useValue: allowAllCredentialGate };
}

/** Use the production gate reader in restricted-runtime PostgreSQL suites. */
export function realCredentialGateProvider(database: DatabaseService) {
  return { provide: CredentialGateService, useValue: new CredentialGateService(database) };
}
