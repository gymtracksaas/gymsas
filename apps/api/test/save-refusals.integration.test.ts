import type { INestApplication } from '@nestjs/common';

import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { customerFixture, id, startCustomerPostgres, type CustomerPostgresHarness } from './support/customer-postgres-harness.js';
import { buildRbacTestApp, forbiddenBody, inactiveBody, memberApi, notFoundBody } from './support/member-rbac-support.js';

const { atlas, rif, suspendedOrg, atlasOne, atlasTwo, rifOnly, suspendedSite, atlasOwner, atlasManager, revokedManager, suspendedOwner } = customerFixture;

const reader = id(910);
const readerRole = id(911);

const users: Record<string, string> = {
  owner: atlasOwner,
  manager: atlasManager,
  revoked: revokedManager,
  suspendedOwner,
  reader,
};

let harness: CustomerPostgresHarness | undefined;
let app: INestApplication | undefined;

const memberBody = (siteId: string) => ({ siteId, firstName: 'Refused', lastName: 'Save', status: 'active' });
const planBody = { name: 'Refused save', durationMonths: 1, price: '100.00' };

type Save = { method: 'post' | 'patch'; path: string; body: object };
type Refusal = { reason: string; actor: string; organization?: string; save: Save; expected: { statusCode: number } };

const createMember = (siteId: string): Save => ({ method: 'post', path: '/members', body: memberBody(siteId) });
const createPlan: Save = { method: 'post', path: '/membership-plans', body: planBody };
const updatePlan = (planId: string): Save => ({ method: 'patch', path: `/membership-plans/${planId}`, body: { name: 'Refused save' } });
const updateMembership = (membershipId: string): Save => ({ method: 'patch', path: `/memberships/${membershipId}`, body: { status: 'suspended' } });

const refusals: readonly (Refusal & { route: string })[] = [
  { route: 'POST /members', reason: 'a tenant the caller does not belong to', actor: 'owner', organization: rif, save: createMember(rifOnly), expected: forbiddenBody },
  { route: 'POST /members', reason: 'a site of another tenant', actor: 'owner', save: createMember(rifOnly), expected: forbiddenBody },
  { route: 'POST /members', reason: 'an unassigned site', actor: 'manager', save: createMember(atlasTwo), expected: forbiddenBody },
  { route: 'POST /members', reason: 'a role without the grant', actor: 'reader', save: createMember(atlasOne), expected: forbiddenBody },
  { route: 'POST /members', reason: 'a revoked staff membership', actor: 'revoked', save: createMember(atlasOne), expected: forbiddenBody },
  { route: 'POST /members', reason: 'a read-only organization', actor: 'suspendedOwner', organization: suspendedOrg, save: createMember(suspendedSite), expected: inactiveBody },
  { route: 'POST /membership-plans', reason: 'a tenant the caller does not belong to', actor: 'owner', organization: rif, save: createPlan, expected: forbiddenBody },
  { route: 'POST /membership-plans', reason: 'a site-scoped manager', actor: 'manager', save: createPlan, expected: forbiddenBody },
  { route: 'POST /membership-plans', reason: 'a role without the grant', actor: 'reader', save: createPlan, expected: forbiddenBody },
  { route: 'POST /membership-plans', reason: 'a revoked staff membership', actor: 'revoked', save: createPlan, expected: forbiddenBody },
  { route: 'POST /membership-plans', reason: 'a read-only organization', actor: 'suspendedOwner', organization: suspendedOrg, save: createPlan, expected: inactiveBody },
  { route: 'PATCH /membership-plans/:id', reason: 'a tenant the caller does not belong to', actor: 'owner', organization: rif, save: updatePlan(id(61)), expected: forbiddenBody },
  { route: 'PATCH /membership-plans/:id', reason: 'a plan of another tenant', actor: 'owner', save: updatePlan(id(61)), expected: notFoundBody },
  { route: 'PATCH /membership-plans/:id', reason: 'a site-scoped manager', actor: 'manager', save: updatePlan(id(60)), expected: forbiddenBody },
  { route: 'PATCH /membership-plans/:id', reason: 'a role without the grant', actor: 'reader', save: updatePlan(id(60)), expected: forbiddenBody },
  { route: 'PATCH /membership-plans/:id', reason: 'a revoked staff membership', actor: 'revoked', save: updatePlan(id(60)), expected: forbiddenBody },
  { route: 'PATCH /membership-plans/:id', reason: 'a read-only organization', actor: 'suspendedOwner', organization: suspendedOrg, save: updatePlan(id(62)), expected: inactiveBody },
  { route: 'PATCH /memberships/:id', reason: 'a tenant the caller does not belong to', actor: 'owner', organization: rif, save: updateMembership(id(72)), expected: forbiddenBody },
  { route: 'PATCH /memberships/:id', reason: 'a membership of another tenant', actor: 'owner', save: updateMembership(id(72)), expected: notFoundBody },
  { route: 'PATCH /memberships/:id', reason: 'an unassigned site', actor: 'manager', save: updateMembership(id(71)), expected: notFoundBody },
  { route: 'PATCH /memberships/:id', reason: 'a role without the grant', actor: 'reader', save: updateMembership(id(70)), expected: forbiddenBody },
  { route: 'PATCH /memberships/:id', reason: 'a revoked staff membership', actor: 'revoked', save: updateMembership(id(70)), expected: forbiddenBody },
  { route: 'PATCH /memberships/:id', reason: 'a read-only organization', actor: 'suspendedOwner', organization: suspendedOrg, save: updateMembership(id(73)), expected: inactiveBody },
];

function send(actor: string, organization: string | undefined, save: Save) {
  if (!app) throw new Error('Application is not started');
  return memberApi(app, actor, organization)[save.method](save.path).send(save.body);
}

async function storedRows() {
  if (!harness) throw new Error('PostgreSQL is not started');
  const [row] = await harness.admin<{ rows: string }[]>`SELECT jsonb_build_object(
    'members', (SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id) FROM app.customers AS c),
    'plans', (SELECT jsonb_agg(to_jsonb(p) ORDER BY p.id) FROM app.membership_plans AS p),
    'memberships', (SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id) FROM app.memberships AS m)
  )::text AS rows`;
  return row?.rows;
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  const { admin, database } = harness;
  await admin`INSERT INTO auth.users VALUES (${reader})`;
  await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES (${readerRole}, ${atlas}, 'Reader', 1)`;
  await admin`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key) VALUES
    (${readerRole},'members.read'),(${readerRole},'memberships.read'),(${readerRole},'plans.read')`;
  await admin`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, custom_role_id)
    VALUES (${id(912)}, ${atlas}, ${reader}, ${readerRole})`;
  await admin`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
    VALUES (${id(913)}, ${atlas}, ${id(912)}, ${atlasOne})`;
  app = await buildRbacTestApp({
    database,
    rollout: new RbacRolloutState([
      'members.read', 'members.create', 'members.update', 'memberships.read', 'memberships.create', 'memberships.update', 'plans.read',
    ]),
    verifyJwt: async (token) => {
      const user = users[token];
      if (!user) throw new Error('Invalid synthetic JWT');
      return { id: user };
    },
  });
});

afterAll(async () => {
  await app?.close();
  await harness?.close();
});

describe('saves the web sends without reading the context first', () => {
  it.each(refusals)('$route refuses $reason and stores nothing', async ({ actor, organization, save, expected }) => {
    const before = await storedRows();
    const response = await send(actor, organization, save);
    expect({ status: response.status, body: response.body }).toEqual({ status: expected.statusCode, body: expected });
    expect(await storedRows()).toBe(before);
  });

  it.each([
    { route: 'POST /members', actor: 'manager', save: createMember(atlasOne), status: 201 },
    { route: 'POST /membership-plans', actor: 'owner', save: createPlan, status: 201 },
    { route: 'PATCH /membership-plans/:id', actor: 'owner', save: updatePlan(id(60)), status: 200 },
    { route: 'PATCH /memberships/:id', actor: 'manager', save: updateMembership(id(70)), status: 200 },
  ])('$route accepts the same body from an allowed caller', async ({ actor, save, status }) => {
    const before = await storedRows();
    await send(actor, undefined, save).expect(status);
    expect(await storedRows()).not.toBe(before);
  });
});
