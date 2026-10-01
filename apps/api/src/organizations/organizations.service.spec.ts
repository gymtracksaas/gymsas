import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import {
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import type {
  DatabaseTransaction,
} from '../database/database.service.js';

import {
  OrganizationsService,
} from './organizations.service.js';

describe('OrganizationsService', () => {
  const tx = {} as DatabaseTransaction;

  const database = {
    withIdentity: vi.fn(),
    withIdentityWrite: vi.fn(),
  };

  const repository = {
    create: vi.fn(),
    findAll: vi.fn(),
    findById: vi.fn(),
    slugExists: vi.fn(),
    update: vi.fn(),
  };

  let service: OrganizationsService;

  beforeEach(() => {
    vi.clearAllMocks();

    database.withIdentity.mockImplementation(
      async (
        _userId: string,
        work: (transaction: DatabaseTransaction) => Promise<unknown>,
      ) => work(tx),
    );

    database.withIdentityWrite.mockImplementation(
      async (
        _userId: string,
        work: (transaction: DatabaseTransaction) => Promise<unknown>,
      ) => work(tx),
    );

    service = new OrganizationsService(
      database as never,
      repository as never,
    );
  });

  it('creates an organization', async () => {
    repository.slugExists.mockResolvedValue(false);

    repository.create.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Gym Test',
      slug: 'gym-test',
      currency: 'MAD',
      timezone: 'Africa/Casablanca',
    });

    const result = await service.create(
      '22222222-2222-4222-8222-222222222222',
      {
        name: 'Gym Test',
        slug: 'gym-test',
      },
    );

    expect(
      repository.slugExists,
    ).toHaveBeenCalledWith(
      tx,
      'gym-test',
    );

    expect(
      repository.create,
    ).toHaveBeenCalled();

    expect(result).toMatchObject({
      name: 'Gym Test',
      slug: 'gym-test',
    });
  });

  it('normalizes slug to lowercase', async () => {
    repository.slugExists.mockResolvedValue(false);
    repository.create.mockImplementation(
      async (
        _tx: DatabaseTransaction,
        input: { slug: string },
      ) => input,
    );

    const result = await service.create(
      '22222222-2222-4222-8222-222222222222',
      {
        name: 'Gym Test',
        slug: 'GYM-TEST',
      },
    );

    expect(result).toMatchObject({
      slug: 'gym-test',
    });
  });

  it('rejects an invalid slug', async () => {
    await expect(
      service.create(
        '22222222-2222-4222-8222-222222222222',
        {
          name: 'Gym Test',
          slug: 'gym test!',
        },
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('rejects a duplicate slug', async () => {
    repository.slugExists.mockResolvedValue(true);

    await expect(
      service.create(
        '22222222-2222-4222-8222-222222222222',
        {
          name: 'Gym Test',
          slug: 'gym-test',
        },
      ),
    ).rejects.toBeInstanceOf(
      ConflictException,
    );
  });

  it('returns organizations visible to the current user', async () => {
    repository.findAll.mockResolvedValue([
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'Gym Test',
      },
    ]);

    const result = await service.findAll(
      '22222222-2222-4222-8222-222222222222',
    );

    expect(result).toHaveLength(1);

    expect(
      repository.findAll,
    ).toHaveBeenCalledWith(tx);
  });

  it('returns an organization by id', async () => {
    const organization = {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Gym Test',
    };

    repository.findById.mockResolvedValue(
      organization,
    );

    const result = await service.findById(
      '22222222-2222-4222-8222-222222222222',
      organization.id,
    );

    expect(result).toEqual(
      organization,
    );
  });

  it('returns 404 when organization does not exist', async () => {
    repository.findById.mockResolvedValue(
      undefined,
    );

    await expect(
      service.findById(
        '22222222-2222-4222-8222-222222222222',
        '11111111-1111-4111-8111-111111111111',
      ),
    ).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });

  it('updates allowed organization metadata', async () => {
    repository.update.mockResolvedValue({
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Updated Gym',
    });

    const result = await service.update(
      '22222222-2222-4222-8222-222222222222',
      '11111111-1111-4111-8111-111111111111',
      {
        name: 'Updated Gym',
      },
    );

    expect(result).toMatchObject({
      name: 'Updated Gym',
    });

    expect(
      repository.update,
    ).toHaveBeenCalledWith(
      tx,
      '11111111-1111-4111-8111-111111111111',
      {
        name: 'Updated Gym',
      },
    );
  });

  it('rejects slug modification', async () => {
    await expect(
      service.update(
        '22222222-2222-4222-8222-222222222222',
        '11111111-1111-4111-8111-111111111111',
        {
          slug: 'new-slug',
        },
      ),
    ).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });
});