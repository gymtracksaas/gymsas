import { describe, expect, it, vi } from 'vitest';

import { PlatformAdminDenied } from '../platform-admin/platform-admin.service.js';
import { authenticationFailures } from '../telemetry/telemetry.request.js';
import { CredentialGateReadFilter } from './credential-gate-read.filter.js';
import { credentialStatusUnavailable } from './credential-gate.service.js';

describe('CredentialGateReadFilter', () => {
  it.each([
    { error: new PlatformAdminDenied('Platform Admin access required'), status: 403, category: 'platform_admin_denied' },
    { error: credentialStatusUnavailable(), status: 503, category: 'credential_gate_unavailable' },
  ])('records $category and keeps the stock response', ({ error, status, category }) => {
    const reply = vi.fn();
    const filter = new CredentialGateReadFilter({ reply, isHeadersSent: () => false, end: vi.fn() } as never);
    const request = {};
    const response = {};
    const host = {
      getArgByIndex: () => response,
      switchToHttp: () => ({ getRequest: () => request, getResponse: () => response }),
    };

    filter.catch(error, host as never);

    expect(authenticationFailures.get(request)).toBe(category);
    expect(reply).toHaveBeenCalledExactlyOnceWith(response, error.getResponse(), status);
  });
});
