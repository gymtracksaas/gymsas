import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { OrganizationsRepository } from '../organizations/organizations.repository.js';
import { SitesRepository } from './sites.repository.js';
import { SitesService } from './sites.service.js';

describe('SitesService', () => {
  const userId = '00000000-0000-4000-8000-000000000010';
  const orgId = '00000000-0000-4000-8000-000000000020';
  const siteId = '00000000-0000-4000-8000-000000000030';
  const tx = {};
  let organizations: { findById: ReturnType<typeof vi.fn> };
  let sites: { create: ReturnType<typeof vi.fn>; findById: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>; findAllByOrganization: ReturnType<typeof vi.fn> };
  let service: SitesService;

  beforeEach(() => {
    organizations = { findById: vi.fn().mockResolvedValue({ id: orgId, timezone: 'Africa/Casablanca' }) };
    sites = { create: vi.fn().mockResolvedValue({ id: siteId }), findById: vi.fn(),
      update: vi.fn(), findAllByOrganization: vi.fn() };
    const database = { withIdentity: vi.fn((_id, work) => work(tx)),
      withIdentityWrite: vi.fn((_id, work) => work(tx)) };
    service = new SitesService(database as unknown as DatabaseService,
      organizations as unknown as OrganizationsRepository, sites as unknown as SitesRepository);
  });

  it('creates a site with the organization timezone', async () => {
    await service.create(userId, orgId, { name: 'Rabat' });
    expect(sites.create).toHaveBeenCalledWith(tx,
      { organizationId: orgId, name: 'Rabat', timezone: 'Africa/Casablanca' });
  });

  it('rejects creation for an invisible organization', async () => {
    organizations.findById.mockResolvedValue(undefined);
    await expect(service.create(userId, orgId, { name: 'Rabat' })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('returns 404 for a site outside the organization', async () => {
    await expect(service.findById(userId, orgId, siteId)).rejects.toBeInstanceOf(NotFoundException);
    expect(sites.findById).toHaveBeenCalledWith(tx, orgId, siteId);
  });

  it('updates mutable metadata and rejects organization reassignment', async () => {
    sites.update.mockResolvedValue({ id: siteId, name: 'New' });
    await expect(service.update(userId, orgId, siteId, { name: 'New' }))
      .resolves.toEqual({ id: siteId, name: 'New' });
    expect(sites.update).toHaveBeenCalledWith(tx, orgId, siteId, { name: 'New' });
    await expect(service.update(userId, orgId, siteId, { organizationId: userId }))
      .rejects.toBeInstanceOf(BadRequestException);
  });
});
