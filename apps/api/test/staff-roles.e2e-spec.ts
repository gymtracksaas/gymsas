import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';

import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { allowAllCredentialGate } from './support/credential-gate-test-double.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { organizationHeader, uuid } from '../src/customer-domain/index.js';
import { createStaffRole, editStaffRolePermissions, confirmStaffRoleEdit } from '../src/staff-roles/staff-roles.validation.js';
import { StaffRolesController } from '../src/staff-roles/staff-roles.controller.js';
import { StaffRolesReadService } from '../src/staff-roles/staff-roles-read.service.js';
import { StaffRolesWriteService } from '../src/staff-roles/staff-roles-write.service.js';
import {
  customerApiClient,
  customerHttpErrors,
  verifySyntheticCustomerJwt,
} from './support/customer-http-test.js';
import { id } from './support/customer-postgres-harness.js';

/**
 * GYM-82 — the Owner role directory HTTP contract.
 *
 * The controller is the real production controller; only the two services are
 * stubbed, because the live membership resolution and the RLS boundary need a
 * real restricted-role PostgreSQL and are proven by
 * `staff-role-rbac.integration.test.ts` instead. What this suite pins is the
 * part that needs no database: routing, the static-route-before-parameter
 * order, the organization header, the pagination bounds, the UUID and the
 * strict request body.
 */
const organizationId = id(1);
const roleId = id(80);
const catalogue = {
  catalogVersion: 1,
  items: [
    {
      key: 'members.read',
      label: 'View members',
      group: 'Members',
      boundary: 'site',
      grantable: true,
      implemented: true,
      activated: false,
      requires: [],
      limitation: null,
    },
    {
      key: 'members.create',
      label: 'Add members',
      group: 'Members',
      boundary: 'site',
      grantable: true,
      implemented: true,
      activated: false,
      requires: ['members.read'],
      limitation: null,
    },
  ],
};

describe('staff role directory HTTP contract (GYM-82)', () => {
  let app: INestApplication;
  let api: ReturnType<typeof customerApiClient>;
  const list = vi.fn();
  const get = vi.fn();
  const permissionCatalogMetadata = vi.fn();
  const create = vi.fn();
  const previewEdit = vi.fn();
  const confirmEdit = vi.fn();

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [StaffRolesController],
      providers: [
        SupabaseJwtGuard,
        { provide: CredentialGateService, useValue: allowAllCredentialGate },
        {
          provide: SupabaseJwtService,
          useValue: { verify: verifySyntheticCustomerJwt },
        },
        {
          provide: StaffRolesReadService,
          useValue: {
            listForRequest: (user: unknown, input: () => { organizationId: string; query: { limit: number; offset: number } }) => {
              const { organizationId, query } = input();
              return list(user, organizationId, query);
            },
            get: (user: unknown, input: () => { organizationId: string; roleId: string }) => {
              const { organizationId, roleId } = input();
              return get(user, organizationId, roleId);
            },
            permissionCatalogMetadata: (user: unknown, input: () => string) =>
              permissionCatalogMetadata(user, input()),
          },
        },
        {
          provide: StaffRolesWriteService,
          useValue: {
            create: (user: unknown, org: unknown, body: unknown) =>
              create(user, organizationHeader(org), createStaffRole(body)),
            previewEdit: (user: unknown, org: unknown, role: unknown, body: unknown) =>
              previewEdit(user, organizationHeader(org), uuid(role), editStaffRolePermissions(body)),
            confirmEdit: (user: unknown, org: unknown, role: unknown, body: unknown) =>
              confirmEdit(user, organizationHeader(org), uuid(role), confirmStaffRoleEdit(body)),
          },
        },
      ],
    }).compile();
    app = module.createNestApplication();
    await app.init();
    api = customerApiClient(app, organizationId);
  });

  beforeEach(() => {
    list.mockReset();
    get.mockReset();
    permissionCatalogMetadata.mockReset();
    create.mockReset();
    previewEdit.mockReset();
    confirmEdit.mockReset();
    list.mockImplementation(
      async (_user: unknown, _organization: string, query: { limit: number; offset: number }) => ({
        items: [],
        limit: query.limit,
        offset: query.offset,
        hasMore: false,
        catalog: catalogue,
      }),
    );
    get.mockImplementation(async (_user: unknown, organization: string, requested: string) => ({
      id: requested,
      organizationId: organization,
      name: 'Front desk',
      catalogVersion: 1,
      permissions: ['members.read'],
      createdAt: '2026-10-20T09:00:00.000Z',
      catalog: catalogue,
    }));
    permissionCatalogMetadata.mockImplementation(async () => catalogue);
    create.mockImplementation(
      async (_user: unknown, organization: string, input: { name: string; permissions: string[] }) => ({
        id: roleId,
        organizationId: organization,
        name: input.name,
        catalogVersion: 1,
        permissions: input.permissions,
        createdAt: '2026-10-20T09:00:00.000Z',
      }),
    );
    previewEdit.mockImplementation(async (_user: unknown, organization: string, requested: string, permissions: string[]) => ({
      roleId: requested, organizationId: organization, sourceRevision: 1,
      proposedPermissions: permissions, added: permissions, removed: [],
      affectedCount: 0, affectedStaff: [], intent: id(81), expiresAt: '2026-10-23T12:10:00.000Z',
    }));
    confirmEdit.mockImplementation(async (_user: unknown, organization: string, requested: string) => ({
      id: requested, organizationId: organization, name: 'Front desk', catalogVersion: 1,
      permissions: ['members.read'], createdAt: '2026-10-20T09:00:00.000Z',
    }));
  });

  afterAll(async () => {
    await app.close();
  });

  it('lists the organization role definitions with the bounded page', async () => {
    const response = await api().get('/staff-roles?limit=10&offset=20').expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(response.body).toEqual({
      items: [],
      limit: 10,
      offset: 20,
      hasMore: false,
      catalog: catalogue,
    });
    expect(list).toHaveBeenCalledTimes(1);
    expect(list.mock.calls[0]![1]).toBe(organizationId);
    expect(list.mock.calls[0]![2]).toEqual({ limit: 10, offset: 20 });
  });

  it('rejects an unknown, repeated or out-of-bounds pagination parameter', async () => {
    for (const query of [
      '?limit=0',
      '?limit=101',
      '?offset=-1',
      '?limit=1&limit=2',
      '?unknown=1',
    ]) {
      await api().get(`/staff-roles${query}`).expect(400).expect(customerHttpErrors.validation);
    }
    expect(list).not.toHaveBeenCalled();
  });

  it('requires a well-formed organization header on every route', async () => {
    await request(app.getHttpServer()).get('/staff-roles')
      .set('Authorization', 'Bearer owner')
      .expect(400)
      .expect(customerHttpErrors.validation);
    await api('owner', 'not-a-uuid').get('/staff-roles').expect(400);
    expect(list).not.toHaveBeenCalled();
  });

  it('serves the static permission catalogue before the role parameter route', async () => {
    const response = await api().get('/staff-roles/permissions').expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(response.body.catalogVersion).toBe(1);
    expect(response.body.items[0]).toMatchObject({
      key: 'members.read',
      grantable: true,
      implemented: true,
      activated: false,
      requires: [],
      limitation: null,
    });
    // What an operation needs is published with the catalogue.
    expect(response.body.items[1]).toMatchObject({
      key: 'members.create',
      requires: ['members.read'],
      limitation: null,
    });
    expect(permissionCatalogMetadata).toHaveBeenCalledTimes(1);
    // The parameter route must not swallow the static one.
    expect(get).not.toHaveBeenCalled();
  });

  it('returns one role definition for a validated role id', async () => {
    const response = await api().get(`/staff-roles/${roleId}`).expect(200);
    expect(response.body).toMatchObject({
      id: roleId,
      organizationId,
      permissions: ['members.read'],
      catalog: catalogue,
    });
    expect(get.mock.calls[0]![2]).toBe(roleId);
  });

  it('rejects a malformed role id before any lookup', async () => {
    await api().get('/staff-roles/not-a-uuid').expect(400).expect(customerHttpErrors.validation);
    expect(get).not.toHaveBeenCalled();
  });

  it('creates a role from exactly {name, permissions} and returns the stored keys', async () => {
    const response = await request(app.getHttpServer())
      .post('/staff-roles')
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', organizationId)
      .send({ name: '  Front desk  ', permissions: ['plans.read', 'members.read'] })
      .expect(201)
      .expect('Cache-Control', 'private, no-store');
    expect(response.body).toMatchObject({
      id: roleId,
      organizationId,
      name: 'Front desk',
      catalogVersion: 1,
      permissions: ['members.read', 'plans.read'],
    });
    expect(create.mock.calls[0]![1]).toBe(organizationId);
    expect(create.mock.calls[0]![2]).toEqual({
      name: 'Front desk',
      permissions: ['members.read', 'plans.read'],
    });
  });

  it('creates a default-deny role with no permission selected', async () => {
    await request(app.getHttpServer())
      .post('/staff-roles')
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', organizationId)
      .send({ name: 'Reception', permissions: [] })
      .expect(201);
    expect(create.mock.calls[0]![2]).toEqual({ name: 'Reception', permissions: [] });
  });

  it('rejects unknown body fields and privileged caller-supplied fields', async () => {
    for (const body of [
      { name: 'Front desk', permissions: [], id: roleId },
      { name: 'Front desk', permissions: [], organizationId },
      { name: 'Front desk', permissions: [], catalogVersion: 2 },
      { name: 'Front desk', permissions: [], template: 'manager' },
      { name: 'Front desk' },
      { permissions: [] },
    ]) {
      await request(app.getHttpServer())
        .post('/staff-roles')
        .set('Authorization', 'Bearer owner')
        .set('X-Organization-Id', organizationId)
        .send(body)
        .expect(400)
        .expect(customerHttpErrors.validation);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it('validates and forwards an exact permission preview request', async () => {
    const response = await api().post(`/staff-roles/${roleId}/permission-edits`).send({
      permissions: ['members.read'],
    }).expect(201).expect('Cache-Control', 'private, no-store');
    expect(response.body).toMatchObject({ roleId, organizationId, proposedPermissions: ['members.read'], affectedCount: 0 });
    expect(previewEdit.mock.calls[0]![1]).toBe(organizationId);
    expect(previewEdit.mock.calls[0]![2]).toBe(roleId);
    expect(previewEdit.mock.calls[0]![3]).toEqual(['members.read']);
    for (const body of [
      { permissions: [], organizationId },
      { permissions: ['unknown.permission'] },
      { permissions: ['plans.create'] },
      { permissions: ['members.read', 'members.read'] },
    ]) {
      await api().post(`/staff-roles/${roleId}/permission-edits`).send(body).expect(400).expect(customerHttpErrors.validation);
    }
    expect(previewEdit).toHaveBeenCalledTimes(1);
  });

  it('requires a strict confirmation intent and forwards the tenant from the header', async () => {
    const intent = id(81);
    const response = await api().post(`/staff-roles/${roleId}/permission-edits/confirm`).send({ intent })
      .expect(201).expect('Cache-Control', 'private, no-store');
    expect(response.body).toMatchObject({ id: roleId, organizationId });
    expect(confirmEdit.mock.calls[0]![1]).toBe(organizationId);
    expect(confirmEdit.mock.calls[0]![2]).toBe(roleId);
    expect(confirmEdit.mock.calls[0]![3]).toBe(intent);
    for (const body of [{ intent: 'forged' }, { intent, organizationId }]) {
      await api().post(`/staff-roles/${roleId}/permission-edits/confirm`).send(body).expect(400).expect(customerHttpErrors.validation);
    }
    expect(confirmEdit).toHaveBeenCalledTimes(1);
  });

  it('rejects a blank, oversized or reserved role name', async () => {
    for (const name of ['', '   ', 'x'.repeat(61), 'owner', 'OWNER', ' platform_admin ']) {
      await request(app.getHttpServer())
        .post('/staff-roles')
        .set('Authorization', 'Bearer owner')
        .set('X-Organization-Id', organizationId)
        .send({ name, permissions: [] })
        .expect(400)
        .expect(customerHttpErrors.validation);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it('rejects unknown, duplicate and protected permission keys', async () => {
    // Every grantable catalogue action has an implemented route since GYM-93
    // (the financial keys are bound by the Finance routes), so there is no
    // grantable key left that no route binds. The rejections that remain are
    // the ones that are properties of the catalogue itself.
    for (const permissions of [
      ['members.destroy'],
      ['members.read', 'members.read'],
      ['plans.create'],
      ['plans.update'],
    ]) {
      await request(app.getHttpServer())
        .post('/staff-roles')
        .set('Authorization', 'Bearer owner')
        .set('X-Organization-Id', organizationId)
        .send({ name: 'Front desk', permissions })
        .expect(400)
        .expect(customerHttpErrors.validation);
    }
    expect(create).not.toHaveBeenCalled();
  });

  it('stores the financial keys now that the Finance routes bind them', async () => {
    const response = await request(app.getHttpServer())
      .post('/staff-roles')
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', organizationId)
      .send({
        name: 'Billing',
        permissions: ['periods.read', 'periods.generate', 'payments.read'],
      })
      .expect(201);
    expect(response.body).toMatchObject({
      permissions: ['payments.read', 'periods.generate', 'periods.read'],
    });
    expect(create.mock.calls[0]![2]).toEqual({
      name: 'Billing',
      permissions: ['payments.read', 'periods.generate', 'periods.read'],
    });
  });

  it('refuses an unauthenticated caller', async () => {
    await request(app.getHttpServer()).get('/staff-roles').expect(401);
    await request(app.getHttpServer())
      .post('/staff-roles')
      .send({ name: 'Front desk', permissions: [] })
      .expect(401);
    expect(list).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('offers no writable surface beyond create', async () => {
    // Role editing, renaming and deletion are GYM-84. There is no route that
    // could reach them, so the request must not find one.
    await request(app.getHttpServer())
      .patch(`/staff-roles/${roleId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', organizationId)
      .send({ name: 'Renamed' })
      .expect(404);
    await request(app.getHttpServer())
      .delete(`/staff-roles/${roleId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', organizationId)
      .expect(404);
    await request(app.getHttpServer())
      .post(`/staff-roles/${roleId}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', organizationId)
      .send({})
      .expect(404);
    expect(create).not.toHaveBeenCalled();
  });
});
