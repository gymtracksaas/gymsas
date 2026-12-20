import { Catch, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { authenticationFailures } from '../telemetry/telemetry.request.js';
import { CredentialGateReadException } from './credential-gate.service.js';

@Catch(CredentialGateReadException)
export class CredentialGateReadFilter extends BaseExceptionFilter<CredentialGateReadException> {
  override catch(error: CredentialGateReadException, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<object>();
    authenticationFailures.set(
      request,
      error.getStatus() === 503
        ? (error.failureCategory ?? 'credential_gate_unavailable')
        : 'credential_gate_denied',
    );
    super.catch(error, host);
  }
}
