import type { CallHandler, ExecutionContext } from '@nestjs/common';
import { firstValueFrom, defer, of } from 'rxjs';
import { describe, expect, it } from 'vitest';

import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { completeIdentityRead } from '../database/read-completion.js';
import { accessFingerprint, loadSelectedWorkspace, noteSelectedWorkspace, SelectedWorkspaceInterceptor, StreamWorkspaceProjection } from './selected-workspace.js';

const USER = '00000000-0000-4000-8000-000000000011';
const ORG_A = '00000000-0000-4000-8000-000000000001';
const ORG_B = '00000000-0000-4000-8000-000000000002';

function http(method: string, headers: Record<string, string>, handler = () => undefined) {
  const set: Record<string, string> = {};
  const response = { headersSent: false, vary: () => undefined, setHeader: (name: string, value: string) => { set[name] = value; } };
  const context = {
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => ({ method, headers, user: { id: USER } }),
      getResponse: () => response,
    }),
  } as unknown as ExecutionContext;
  return { context, set };
}

async function authorizedRead(tx: DatabaseTransaction, organizationId: string, authorized = true): Promise<void> {
  noteSelectedWorkspace(tx, USER, organizationId);
  if (!authorized) throw new Error('FORBIDDEN');
  await completeIdentityRead(tx);
}

function txReturning(organizationId: string, statements: string[] = [], announcementSummary: unknown = null) {
  return {
    execute: async () => { statements.push(organizationId); return [{
      platformAdmin: false,
      organizationCount: 2,
      memberships: [{
        id: organizationId, name: 'Atlas', status: 'active', role: 'owner', customRoleId: null, customRoleName: null,
        permissions: [], sites: [], cashPinRequired: false, hasCashPin: true, announcementSummary,
      }],
    }]; },
  } as unknown as DatabaseTransaction;
}

const interceptor = new SelectedWorkspaceInterceptor(RbacRolloutState.disabled());
const requested = { 'x-gymtrack-workspace': 'selected' };

describe('SelectedWorkspaceInterceptor', () => {
  it('wraps a read whose scope resolved the selected organization', async () => {
    const { context, set } = http('GET', requested);
    const handler: CallHandler = { handle: () => defer(async () => {
      await authorizedRead(txReturning(ORG_A), ORG_A);
      return { items: [] };
    }) };
    const body = await firstValueFrom(interceptor.intercept(context, handler));
    expect(set['x-gymtrack-workspace']).toBe('selected');
    expect(body).toMatchObject({ data: { items: [] }, workspace: { organizationCount: 2, organization: { id: ORG_A, role: 'owner' } } });
  });

  it('does not project a second workspace on a streaming handler', async () => {
    const descriptor = { value: () => undefined };
    StreamWorkspaceProjection()({}, 'stream', descriptor);
    const { context, set } = http('GET', requested, descriptor.value);
    const statements: string[] = [];
    const body = await firstValueFrom(interceptor.intercept(context, { handle: () => defer(async () => {
      await authorizedRead(txReturning(ORG_A, statements), ORG_A);
      return { items: [] };
    }) }));
    expect(body).toEqual({ items: [] });
    expect(set).toEqual({});
    expect(statements).toEqual([]);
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
      await authorizedRead(txReturning(ORG_A), ORG_A);
      await authorizedRead(txReturning(ORG_B), ORG_B);
      return { items: [] };
    }) };
    expect(await firstValueFrom(interceptor.intercept(context, handler))).toEqual({ items: [] });
    expect(set).toEqual({});
  });

  it('never projects a write or an unrequested read, and captures nothing outside a projected request', async () => {
    for (const [method, headers] of [['POST', requested], ['GET', {}]] as const) {
      const { context, set } = http(method, headers);
      const handler: CallHandler = { handle: () => defer(async () => {
        await authorizedRead(txReturning(ORG_A), ORG_A);
        return { id: 'x' };
      }) };
      expect(await firstValueFrom(interceptor.intercept(context, handler))).toEqual({ id: 'x' });
      expect(set).toEqual({});
    }
  });

  it('runs no workspace query when the read is denied after scope resolution', async () => {
    const { context, set } = http('GET', requested);
    const statements: string[] = [];
    const handler: CallHandler = { handle: () => defer(async () => {
      await authorizedRead(txReturning(ORG_A, statements), ORG_A, false);
      return { items: [] };
    }) };
    await expect(firstValueFrom(interceptor.intercept(context, handler))).rejects.toThrow('FORBIDDEN');
    expect(statements).toEqual([]);
    expect(set).toEqual({});
  });

  it('loads the workspace only in the transaction that verified the organization', async () => {
    const { context } = http('GET', requested);
    const statements: string[] = [];
    const verifying = txReturning(ORG_A, statements);
    const handler: CallHandler = { handle: () => defer(async () => {
      noteSelectedWorkspace(verifying, USER, ORG_A);
      await completeIdentityRead(txReturning(ORG_B, statements));
      await completeIdentityRead(verifying);
      await completeIdentityRead(verifying);
      return { items: [] };
    }) };
    const body = await firstValueFrom(interceptor.intercept(context, handler));
    expect(statements).toEqual([ORG_A]);
    expect(body).toMatchObject({ workspace: { organization: { id: ORG_A } } });
  });
});

describe('loadSelectedWorkspace announcement summary', () => {
  const important = { id: '00000000-0000-4000-8000-000000000031', title: 'Closed', body: 'Friday', publishedAt: '2026-12-17T08:00:00+00:00', priority: 'important', read: false };

  it('projects the bell summary from the same workspace statement', async () => {
    const statements: string[] = [];
    const workspace = await loadSelectedWorkspace(
      txReturning(ORG_A, statements, { total: 3, unread: 2, delay: 1500.2, importantAnnouncement: important }),
      { id: USER }, ORG_A, RbacRolloutState.disabled(),
    );
    expect(statements).toHaveLength(1);
    expect(workspace?.announcementSummary).toEqual({ total: 3, unread: 2, unreadNotifications: 0, importantAnnouncement: important, refreshAfterMs: 1501 });
  });

  it('omits the refresh hint when nothing expires and drops a malformed important announcement', async () => {
    const workspace = await loadSelectedWorkspace(
      txReturning(ORG_A, [], { total: 1, unread: 0, delay: null, importantAnnouncement: { ...important, priority: 'normal' } }),
      { id: USER }, ORG_A, RbacRolloutState.disabled(),
    );
    expect(workspace?.announcementSummary).toEqual({ total: 1, unread: 0, unreadNotifications: 0, importantAnnouncement: null });
  });

  it('keeps an announcement without reading records apart from a read or an unread one', async () => {
    for (const [stored, read] of [[true, true], [false, false], [null, null], [undefined, null], ['yes', null]] as const) {
      const workspace = await loadSelectedWorkspace(
        txReturning(ORG_A, [], { total: 1, unread: read === false ? 1 : 0, delay: null, importantAnnouncement: { ...important, read: stored } }),
        { id: USER }, ORG_A, RbacRolloutState.disabled(),
      );
      expect(workspace?.announcementSummary?.importantAnnouncement?.read).toBe(read);
    }
  });

  it('returns no summary when the database withholds it for an inactive organization', async () => {
    const workspace = await loadSelectedWorkspace(txReturning(ORG_A), { id: USER }, ORG_A, RbacRolloutState.disabled());
    expect(workspace?.announcementSummary).toBeNull();
  });
});

describe('loadSelectedWorkspace access fingerprint', () => {
  it('carries the same fingerprint with or without the announcement summary', async () => {
    const statements: string[] = [];
    const rollout = RbacRolloutState.disabled();
    const full = await loadSelectedWorkspace(txReturning(ORG_A, statements, { total: 1, delay: null, importantAnnouncement: null }), { id: USER }, ORG_A, rollout);
    const check = await loadSelectedWorkspace(txReturning(ORG_A, statements), { id: USER }, ORG_A, rollout, 'access_check');

    expect(statements).toHaveLength(2);
    expect(full?.accessFingerprint).toBe(accessFingerprint(USER, full!.organization, 2, false, rollout));
    expect(check?.accessFingerprint).toBe(full?.accessFingerprint);
    expect(check?.announcementSummary).toBeNull();
  });

  it('withholds the workspace and its fingerprint for another organization', async () => {
    await expect(loadSelectedWorkspace(txReturning(ORG_B), { id: USER }, ORG_A, RbacRolloutState.disabled(), 'access_check')).resolves.toBeNull();
  });
});
