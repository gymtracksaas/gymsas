import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database/database.service.js';
import { OrganizationsRepository } from './organizations.repository.js';
import { OrganizationsService } from './organizations.service.js';

describe('OrganizationsService', () => {
  const userId = '00000000-0000-4000-8000-000000000010';
  const id = '00000000-0000-4000-8000-000000000020';
  const tx = {};
  let repository: { create: ReturnType<typeof vi.fn>; slugExists: ReturnType<typeof vi.fn>;
    findById: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn>;
    findAll: ReturnType<typeof vi.fn> };
  let service: OrganizationsService;

  beforeEach(() => {
    repository = { create: vi.fn(), slugExists: vi.fn().mockResolvedValue(false),
      findById: vi.fn(), update: vi.fn(), findAll: vi.fn() };
    const database = { withIdentity: vi.fn((_id, work) => work(tx)),
      withIdentityWrite: vi.fn((_id, work) => work(tx)) };
    service = new OrganizationsService(database as unknown as DatabaseService,
      repository as unknown as OrganizationsRepository);
  });

  it('creates a normalized organization', async () => {
    repository.create.mockResolvedValue({ id, slug: 'atlas-fitness' });
    await expect(service.create(userId, { name: 'Atlas', slug: 'Atlas-Fitness' }))
      .resolves.toEqual({ id, slug: 'atlas-fitness' });
    expect(repository.create).toHaveBeenCalledWith(tx, { name: 'Atlas', slug: 'atlas-fitness' });
  });

  it('rejects duplicate and invalid slugs', async () => {
    repository.slugExists.mockResolvedValue(true);
    await expect(service.create(userId, { name: 'Atlas', slug: 'atlas' })).rejects.toBeInstanceOf(ConflictException);
    await expect(service.create(userId, { name: 'Atlas', slug: 'bad slug' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('updates only mutable metadata and rejects slug changes', async () => {
    repository.update.mockResolvedValue({ id, name: 'New' });
    await expect(service.update(userId, id, { name: 'New' })).resolves.toEqual({ id, name: 'New' });
    expect(repository.update).toHaveBeenCalledWith(tx, id, { name: 'New' });
    await expect(service.update(userId, id, { slug: 'new' })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('returns 404 for an invisible organization', async () => {
    await expect(service.findById(userId, id)).rejects.toBeInstanceOf(NotFoundException);
  });
});
