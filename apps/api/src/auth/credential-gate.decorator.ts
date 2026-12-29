import { applyDecorators, SetMetadata } from '@nestjs/common';

/**
 * Marks the only routes that stay reachable while an identity's credential
 * gate is set (GYM-79).
 *
 * The allowlist is deliberately tiny and reviewed: the onboarding status read
 * the trusted password-change command, and first-site setup (which rechecks
 * credentials internally before its narrow database command). Everything else — every business,
 * Admin and context route — is denied by the single JWT choke point. A UI
 * redirect is never the enforcement.
 */
export const CREDENTIAL_GATE_EXEMPT = 'credential_gate_exempt';

export const CredentialGateExempt = () =>
  SetMetadata(CREDENTIAL_GATE_EXEMPT, true);

export const CREDENTIAL_GATE_IN_SERVICE = 'credential_gate_in_service';

export const CredentialGateInService = () =>
  applyDecorators(
    SetMetadata(CREDENTIAL_GATE_EXEMPT, true),
    SetMetadata(CREDENTIAL_GATE_IN_SERVICE, true),
  );

export const CREDENTIAL_GATE_IN_TRANSACTION = 'credential_gate_in_transaction';

export const CredentialGateInTransaction = () =>
  applyDecorators(
    CredentialGateInService(),
    SetMetadata(CREDENTIAL_GATE_IN_TRANSACTION, true),
  );
