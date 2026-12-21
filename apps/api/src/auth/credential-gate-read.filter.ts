import { Catch, type ArgumentsHost } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { PlatformAdminDenied } from '../platform-admin/platform-admin.service.js';
import { authenticationFailures } from '../telemetry/telemetry.request.js';
import { CredentialGateReadException } from './credential-gate.service.js';

@Catch(CredentialGateReadException, PlatformAdminDenied)
export class CredentialGateReadFilter extends BaseExceptionFilter<CredentialGateReadException | PlatformAdminDenied> {
  override catch(error: CredentialGateReadException | PlatformAdminDenied, host: ArgumentsHost): void {
    const request = host.switchToHttp().getRequest<object>();
    authenticationFailures.set(
      request,
      error instanceof CredentialGateReadException
        ? error.getStatus() === 503
          ? (error.failureCategory ?? 'credential_gate_unavailable')
          : 'credential_gate_denied'
        : 'platform_admin_denied',
    );
    super.catch(error, host);
  }
}
