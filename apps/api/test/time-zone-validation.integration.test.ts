import { type INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminProvisioningModule } from '../src/admin-provisioning/admin-provisioning.module.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseModule } from '../src/database/database.module.js';
import { DatabaseService } from '../src/database/database.service.js';
import { SitesModule } from '../src/sites/sites.module.js';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlasOwner, platformOnly } = customerFixture;

const zones = [
  { zone: 'Africa/Casablanca', accepted: true },
  { zone: 'Europe/Paris', accepted: true },
  { zone: 'UTC', accepted: true },
  { zone: '+01:00', accepted: false },
  { zone: '+0100', accepted: false },
  { zone: 'Africa/casablanca', accepted: false },
  { zone: 'Mars/Olympus', accepted: false },
  { zone: 'posix/Africa/Casablanca', accepted: false },
  { zone: '', accepted: false },
  { zone: ' Africa/Casablanca ', accepted: false },
];

const refusedByAdmin = {
  statusCode: 400,
  error: 'Bad Request',
  code: 'INVALID_TIMEZONE',
  message: 'Invalid timezone',
};

type Gym = { org: string; site: string };

describe('time zone validation on real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let app: INestApplication;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true }),
        DatabaseModule,
        AdminProvisioningModule,
        SitesModule,
      ],
    })
      .overrideProvider(DatabaseService)
      .useValue(harness.database)
      .overrideProvider(SupabaseJwtService)
      .useValue({ verify: async (token: string) => ({ id: token }) })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    try {
      await app?.close();
    } finally {
      await harness?.close();
    }
  });

  const server = () => request(app.getHttpServer());
  const admin = {
    post: (path: string) =>
      server().post(`/v1/admin/organizations${path}`).set('Authorization', `Bearer ${platformOnly}`),
    patch: (path: string) =>
      server().patch(`/v1/admin/organizations${path}`).set('Authorization', `Bearer ${platformOnly}`),
  };
  const owner = (method: 'post' | 'patch', path: string, gym: Gym) =>
    server()[method](path).set('Authorization', `Bearer ${atlasOwner}`).set('X-Organization-Id', gym.org);

  async function newGym(zone = 'Africa/Casablanca'): Promise<Gym> {
    const org = randomUUID();
    const site = randomUUID();
    await harness.admin`INSERT INTO app.organizations(id,name,slug,status,timezone)
      VALUES (${org},'Zone gym',${`zone-${org}`},'active',${zone})`;
    await harness.admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role)
      VALUES (${randomUUID()},${org},${atlasOwner},'owner')`;
    await harness.admin`INSERT INTO app.sites(id,organization_id,name,timezone)
      VALUES (${site},${org},'Existing',${zone})`;
    return { org, site };
  }

  async function stored({ org }: Gym) {
    const [row] = await harness.admin`SELECT
      (SELECT count(*)::int FROM app.organizations) AS organizations,
      (SELECT count(*)::int FROM private.audit_events) AS audits,
      (SELECT jsonb_build_array(name, timezone) FROM app.organizations WHERE id = ${org}) AS organization,
      (SELECT jsonb_agg(jsonb_build_array(name, timezone) ORDER BY name) FROM app.sites WHERE organization_id = ${org}) AS sites`;
    return row;
  }

  const ownerRefusal = { code: 'VALIDATION_ERROR' };
  const endpoints = [
    {
      name: 'administrator creates an organization',
      success: 201,
      refusal: refusedByAdmin,
      send: (_gym: Gym, timezone: string) =>
        admin.post('').send({ name: 'New gym', slug: `zone-${randomUUID()}`, timezone }),
    },
    {
      name: 'administrator edits an organization',
      success: 200,
      refusal: refusedByAdmin,
      send: (gym: Gym, timezone: string) => admin.patch(`/${gym.org}`).send({ timezone }),
    },
    {
      name: 'administrator creates a site',
      success: 201,
      refusal: refusedByAdmin,
      send: (gym: Gym, timezone: string) => admin.post(`/${gym.org}/sites`).send({ name: 'Added', timezone }),
    },
    {
      name: 'administrator edits a site',
      success: 200,
      refusal: refusedByAdmin,
      send: (gym: Gym, timezone: string) => admin.patch(`/${gym.org}/sites/${gym.site}`).send({ timezone }),
    },
    {
      name: 'owner creates a site',
      success: 201,
      refusal: ownerRefusal,
      send: (gym: Gym, timezone: string) => owner('post', '/sites', gym).send({ name: 'Added', timezone }),
    },
    {
      name: 'owner edits a site',
      success: 200,
      refusal: ownerRefusal,
      send: (gym: Gym, timezone: string) =>
        owner('patch', `/sites/${gym.site}`, gym).send({ name: 'Existing', timezone }),
    },
  ];

  it.each(zones)('answers "$zone" the same way to administrators and owners', async ({ zone, accepted }) => {
    for (const endpoint of endpoints) {
      const gym = await newGym();
      const before = await stored(gym);
      const response = await endpoint.send(gym, zone);
      expect({ endpoint: endpoint.name, status: response.status }).toEqual({
        endpoint: endpoint.name,
        status: accepted ? endpoint.success : 400,
      });
      if (accepted) {
        expect(response.body.timezone).toBe(zone);
      } else {
        expect(response.body).toMatchObject(endpoint.refusal);
        expect(await stored(gym)).toEqual(before);
      }
    }
  });

  it('keeps the current zones when none is sent', async () => {
    const gym = await newGym('Europe/Paris');
    const organization = await admin.post('').send({ name: 'Default zone', slug: `zone-${randomUUID()}` }).expect(201);
    expect(organization.body.timezone).toBe('Africa/Casablanca');
    const site = await admin.post(`/${gym.org}/sites`).send({ name: 'Inherited' }).expect(201);
    expect(site.body.timezone).toBe('Europe/Paris');
    const renamedOrganization = await admin.patch(`/${gym.org}`).send({ name: 'Renamed' }).expect(200);
    expect(renamedOrganization.body.timezone).toBe('Europe/Paris');
    const renamedSite = await admin.patch(`/${gym.org}/sites/${gym.site}`).send({ name: 'Renamed' }).expect(200);
    expect(renamedSite.body.timezone).toBe('Europe/Paris');
  });

  it('never copies a stored unusable zone and still lets an administrator correct it', async () => {
    const gym = await newGym('+01:00');
    const before = await stored(gym);
    const copy = await admin.post(`/${gym.org}/sites`).send({ name: 'Copied' }).expect(400);
    expect(copy.body).toEqual(refusedByAdmin);
    expect(await stored(gym)).toEqual(before);

    const renamed = await admin.patch(`/${gym.org}/sites/${gym.site}`).send({ name: 'Renamed' }).expect(200);
    expect(renamed.body.timezone).toBe('+01:00');
    await admin.patch(`/${gym.org}/sites/${gym.site}`).send({ timezone: 'Africa/Casablanca' }).expect(200);
    await admin.patch(`/${gym.org}`).send({ timezone: 'Africa/Casablanca' }).expect(200);
    await admin.post(`/${gym.org}/sites`).send({ name: 'Copied' }).expect(201);
  });

  it('denies a caller without administrator access before looking at the zone', async () => {
    const gym = await newGym();
    await server()
      .patch(`/v1/admin/organizations/${gym.org}`)
      .set('Authorization', `Bearer ${atlasOwner}`)
      .send({ timezone: '+01:00' })
      .expect(403);
  });
});
