import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';

import { authenticationFailures } from '../telemetry/telemetry.request.js';
import { SupabaseJwtService, VerificationFailure, VerificationUnavailable } from './supabase-jwt.service.js';
import {
  CredentialGateService,
  classifyCredentialGateFailure,
  credentialGateException,
  sessionInvalidated,
  type CredentialGateDecision,
} from './credential-gate.service.js';
import { CREDENTIAL_GATE_EXEMPT, CREDENTIAL_GATE_IN_SERVICE } from './credential-gate.decorator.js';
import type { AuthenticatedUser } from './auth-user.js';

export const REQUEST_USER_KEY = 'user';

export function extractBearerToken(authorization: unknown): string | null {
  if (typeof authorization !== 'string') {
    return null;
  }
  if (authorization.slice(0, 6).toLowerCase() !== 'bearer') {
    return null;
  }
  let tokenStart = 6;
  if (!authorization.charAt(tokenStart) || authorization.charAt(tokenStart).trim() !== '') {
    return null;
  }
  while (tokenStart < authorization.length && authorization.charAt(tokenStart).trim() === '') {
    tokenStart += 1;
  }
  const token = authorization.slice(tokenStart).trim();
  return token ? token : null;
}

/**
 * The single protected-route choke point (GYM-79 extends it).
 *
 * Every protected controller reaches the API through here — directly or through
 * `@CustomerDomainHttp()`. Verification of the token and enforcement of the
 * identity's live credential gate therefore cannot drift apart.
 *
 * Default is deny: once a gate row exists in any state other than `completed`
 * (or a completed row whose cutoff invalidates this token), every route is
 * refused unless it carries `@CredentialGateExempt()`. The allowlist covers the minimal onboarding status, trusted password-change
 * command, and first-site setup, which rechecks credentials internally.
 * Completed credentials still do not unlock provisioning business access. Logout is a web route that ends the session and is unaffected.
 *
 * A database failure while reading the gate is answered with 503, never with
 * "allowed".
 */
@Injectable()
export class SupabaseJwtGuard implements CanActivate {
  constructor(
    private readonly supabaseJwt: SupabaseJwtService,
    private readonly credentialGate: CredentialGateService,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<{
      headers?: Record<string, unknown>;
      user?: AuthenticatedUser;
    }>();

    const token = extractBearerToken(request.headers?.['authorization']);
    if (!token) {
      authenticationFailures.set(request, request.headers?.['authorization'] === undefined ? 'missing_bearer' : 'malformed_bearer');
      throw new UnauthorizedException('Not authenticated');
    }

    try {
      request.user = await this.supabaseJwt.verify(token);
    } catch (error) {
      authenticationFailures.set(
        request,
        error instanceof VerificationFailure || error instanceof VerificationUnavailable
          ? error.category
          : 'verification_unavailable',
      );
      if (error instanceof UnauthorizedException || error instanceof ServiceUnavailableException) {
        throw error;
      }
      throw new UnauthorizedException('Not authenticated');
    }

    const exempt = this.reflector.getAllAndOverride<boolean>(CREDENTIAL_GATE_EXEMPT, [
      context.getHandler(),
      context.getClass(),
    ]);
    const checkedInService = this.reflector.getAllAndOverride<boolean>(CREDENTIAL_GATE_IN_SERVICE, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (checkedInService === true) return true;

    let decision: CredentialGateDecision;
    try {
      if (exempt !== true) decision = await this.credentialGate.evaluate(request.user);
      else if (await this.credentialGate.isSessionActive(request.user)) return true;
      else decision = sessionInvalidated;
    } catch (error) {
      authenticationFailures.set(request, classifyCredentialGateFailure(error));
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: 'CREDENTIAL_STATUS_UNAVAILABLE',
        message: 'Credential status is unavailable',
      });
    }
    if (decision.kind === 'deny') {
      authenticationFailures.set(request, 'credential_gate_denied');
      throw credentialGateException(decision);
    }
    return true;
  }
}
