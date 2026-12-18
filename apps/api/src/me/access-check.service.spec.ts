import { EXCEPTION_FILTERS_METADATA, GUARDS_METADATA } from '@nestjs/common/constants.js';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CredentialGateService } from '../auth/credential-gate.service.js';
import { CREDENTIAL_GATE_EXEMPT } from '../auth/credential-gate.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainExceptionFilter } from '../customer-domain/errors/customer-domain.filter.js';
import { AccessCheckController } from './access-check.controller.js';
import { AccessCheckService } from './access-check.service.js';
import type { ContextOrganization } from './me-context.types.js';
import * as workspaceModule from './selected-workspace.js';
import { accessFingerprint } from './selected-workspace.js';

const USER = '00000000-0000-4000-8000-000000000011';
const ORGANIZATION = '00000000-0000-4000-8000-000000000001';
const SITE_A = '00000000-0000-4000-8000-000000000021';
const SITE_B = '00000000-0000-4000-8000-000000000022';
const ROLE = '00000000-0000-4000-8000-000000000031';

const owner: ContextOrganization = {
  id: ORGANIZATION, name: 'Atlas', role: 'owner', status: 'active',
  sites: [{ id: SITE_A, name: 'A', timezone: 'Africa/Casablanca' }], cashPinRequired: false, hasCashPin: true,
};
const custom: ContextOrganization = {
  ...owner, role: 'custom', customRole: { id: ROLE, name: 'Desk', permissions: ['members.read'] },
};
const disabled = RbacRolloutState.disabled();

describe('accessFingerprint', () => {
  const base = accessFingerprint(USER, owner, 1, false, disabled);

  it('is deterministic and ignores display-only fields and site order', () => {
    const renamed = { ...owner, name: 'Atlas renamed', sites: [{ id: SITE_A, name: 'Renamed', timezone: 'Africa/Casablanca' }] };
    expect(accessFingerprint(USER, renamed, 1, false, disabled)).toBe(base);
    const two = { ...owner, sites: [owner.sites[0]!, { id: SITE_B, name: 'B', timezone: 'UTC' }] };
    const reversed = { ...owner, sites: [{ id: SITE_B, name: 'B', timezone: 'UTC' }, owner.sites[0]!] };
    expect(accessFingerprint(USER, two, 1, false, disabled)).toBe(accessFingerprint(USER, reversed, 1, false, disabled));
    expect(base).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it.each([
    ['another actor', () => accessFingerprint('00000000-0000-4000-8000-000000000012', owner, 1, false, disabled)],
    ['another organization', () => accessFingerprint(USER, { ...owner, id: '00000000-0000-4000-8000-000000000002' }, 1, false, disabled)],
    ['a role change', () => accessFingerprint(USER, { ...owner, role: 'manager' }, 1, false, disabled)],
    ['a lifecycle change', () => accessFingerprint(USER, { ...owner, status: 'suspended' }, 1, false, disabled)],
    ['a site reassignment', () => accessFingerprint(USER, { ...owner, sites: [{ id: SITE_B, name: 'A', timezone: 'Africa/Casablanca' }] }, 1, false, disabled)],
    ['a revoked site', () => accessFingerprint(USER, { ...owner, sites: [] }, 1, false, disabled)],
    ['a cash PIN policy change', () => accessFingerprint(USER, { ...owner, cashPinRequired: true }, 1, false, disabled)],
    ['a cash PIN credential change', () => accessFingerprint(USER, { ...owner, hasCashPin: false }, 1, false, disabled)],
    ['platform routing eligibility', () => accessFingerprint(USER, owner, 1, true, disabled)],
    ['another visible membership', () => accessFingerprint(USER, owner, 2, false, disabled)],
    ['a rollout change', () => accessFingerprint(USER, owner, 1, false, new RbacRolloutState(['members.read']))],
  ])('changes for %s', (_name, changed) => {
    expect(changed()).not.toBe(base);
  });

  it('changes when a custom role or its effective grants change', () => {
    const rollout = new RbacRolloutState(['members.read', 'plans.read']);
    const granted = accessFingerprint(USER, custom, 1, false, rollout);
    expect(accessFingerprint(USER, { ...custom, customRole: { ...custom.customRole!, permissions: ['members.read', 'plans.read'] } }, 1, false, rollout)).not.toBe(granted);
    expect(accessFingerprint(USER, { ...custom, customRole: { ...custom.customRole!, id: '00000000-0000-4000-8000-000000000032' } }, 1, false, rollout)).not.toBe(granted);
    expect(accessFingerprint(USER, { ...custom, customRole: { ...custom.customRole!, name: 'Renamed' } }, 1, false, rollout)).toBe(granted);
  });
});

describe('AccessCheckService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function service(workspace: unknown) {
    const tx = {};
    const budgets: unknown[] = [];
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (inner: unknown) => Promise<unknown>, budget: unknown) => {
        budgets.push(budget);
        return work(tx);
      },
    } as unknown as CredentialGateService;
    const load = vi.spyOn(workspaceModule, 'loadSelectedWorkspace').mockResolvedValue(workspace as never);
    return { check: new AccessCheckService(gate, disabled), load, tx, budgets };
  }

  it('returns only the organization and fingerprint from the live projection, without the announcement summary', async () => {
    const { check, load, tx, budgets } = service({
      user: { id: USER }, organization: owner, organizationCount: 1, platformAdmin: false,
      announcementSummary: null, accessFingerprint: 'fingerprint',
    });
    const budget = { signal: new AbortController().signal };

    await expect(check.check({ id: USER }, ORGANIZATION, '/access-check', budget as never))
      .resolves.toEqual({ organizationId: ORGANIZATION, accessFingerprint: 'fingerprint' });
    expect(load).toHaveBeenCalledWith(tx, { id: USER }, ORGANIZATION, disabled, 'access_check');
    expect(budgets).toEqual([budget]);
  });

  it('denies a revoked or invisible membership', async () => {
    const { check } = service(null);
    await expect(check.check({ id: USER }, ORGANIZATION, '/access-check'))
      .rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
  });

  it.each([
    ['a missing organization header', undefined, '/access-check'],
    ['a malformed organization header', 'nope', '/access-check'],
    ['a query parameter', ORGANIZATION, '/access-check?fingerprint=abc'],
  ])('rejects %s without reading the projection', async (_name, organization, url) => {
    const { check, load } = service(null);
    await expect(check.check({ id: USER }, organization, url))
      .rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(load).not.toHaveBeenCalled();
  });
});

describe('AccessCheckController', () => {
  it('authenticates, gates in the read transaction and maps errors through the customer filter', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, AccessCheckController)).toContain(SupabaseJwtGuard);
    expect(Reflect.getMetadata(CREDENTIAL_GATE_EXEMPT, AccessCheckController.prototype.check)).toBe(true);
    expect(Reflect.getMetadata(EXCEPTION_FILTERS_METADATA, AccessCheckController.prototype.check)).toEqual([CustomerDomainExceptionFilter]);
  });
});
