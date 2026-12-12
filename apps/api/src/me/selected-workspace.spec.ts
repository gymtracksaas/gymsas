import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { firstValueFrom, defer, of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { captureSelectedWorkspace, SelectedWorkspaceInterceptor } from './selected-workspace.js';

const USER = '00000000-0000-4000-8000-000000000011';
const ORG_A = '00000000-0000-4000-8000-000000000001';
const ORG_B = '00000000-0000-4000-8000-000000000002';

function http(method: string, headers: Record<string, string>) {
  const set: Record<string, string> = {};
  const response = { headersSent: false, vary: () => undefined, setHeader: (name: string, value: string) => { set[name] = value; } };
  const context = {
    switchToHttp: () => ({
      getRequest: () => ({ method, headers, user: { id: USER } }),
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return { context, set };
}

function txReturning(organizationId: string) {
  return {
    execute: async () => [{
      platformAdmin: false,
      organizationCount: 2,
      memberships: [{
        id: organizationId, name: 'Atlas', status: 'active', role: 'owner', customRoleId: null, customRoleName: null,
        permissions: [], sites: [], cashPinRequired: false, hasCashPin: true,
      }],
    }],
  } as unknown as DatabaseTransaction;
}

const interceptor = new SelectedWorkspaceInterceptor(RbacRolloutState.disabled());
const requested = { 'x-gymtrack-workspace': 'selected' };

describe('SelectedWorkspaceInterceptor', () => {
  it('wraps a read whose scope resolved the selected organization', async () => {
    const { context, set } = http('GET', requested);
    const handler: CallHandler = { handle: () => defer(async () => {
      await captureSelectedWorkspace(txReturning(ORG_A), USER, ORG_A);
      return { items: [] };
    }) };
    const body = await firstValueFrom(interceptor.intercept(context, handler));
    expect(set['x-gymtrack-workspace']).toBe('selected');
    expect(body).toMatchObject({ data: { items: [] }, workspace: { organizationCount: 2, organization: { id: ORG_A, role: 'owner' } } });
  });

  it('leaves the body unwrapped when no scope was resolved', async () => {
    const { context, set } = http('GET', requested);
    const body = await firstValueFrom(interceptor.intercept(context, { handle: () => of({ items: [] }) }));
    expect(body).toEqual({ items: [] });
    expect(set).toEqual({});
  });

  it('refuses to project when one request resolves two organizations', async () => {
    const { context, set } = http('GET', requested);
    const handler: CallHandler = { handle: () => defer(async () => {
      await captureSelectedWorkspace(txReturning(ORG_A), USER, ORG_A);
      await captureSelectedWorkspace(txReturning(ORG_B), USER, ORG_B);
      return { items: [] };
    }) };
    expect(await firstValueFrom(interceptor.intercept(context, handler))).toEqual({ items: [] });
    expect(set).toEqual({});
  });

  it('never projects a write or an unrequested read, and captures nothing outside a projected request', async () => {
    for (const [method, headers] of [['POST', requested], ['GET', {}]] as const) {
      const { context, set } = http(method, headers);
      const handler: CallHandler = { handle: () => defer(async () => {
        await captureSelectedWorkspace(txReturning(ORG_A), USER, ORG_A);
        return { id: 'x' };
      }) };
      expect(await firstValueFrom(interceptor.intercept(context, handler))).toEqual({ id: 'x' });
      expect(set).toEqual({});
    }
  });
});
