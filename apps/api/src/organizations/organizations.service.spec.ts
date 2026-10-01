import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import {
  DatabaseService,
} from '../database/database.service.js';

import {
  safeDatabaseError,
  uuidInput,
} from '../metadata/input.js';

import {
  parseCreateOrganization,
} from './dto/create-organization.dto.js';

import {
  parseUpdateOrganization,
} from './dto/update-organization.dto.js';

import {
  OrganizationsRepository,
} from './organizations.repository.js';

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly database:
      DatabaseService,

    private readonly repository:
      OrganizationsRepository,
  ) {}

  async create(
    userId: string,
    body: unknown,
  ) {
    const input =
      parseCreateOrganization(body);

    input.slug =
      input.slug.toLowerCase();

    if (
      !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(
        input.slug,
      )
    ) {
      throw new BadRequestException(
        'Invalid slug',
      );
    }

    try {
      return await this.database
        .withIdentityWrite(
          userId,
          async (tx) => {
            const exists =
              await this.repository
                .slugExists(
                  tx,
                  input.slug,
                );

            if (exists) {
              throw new ConflictException(
                'Organization slug already exists',
              );
            }

            return this.repository.create(
              tx,
              input,
            );
          },
        );
    } catch (error) {
      if (
        postgresErrorCode(error) ===
        '23505'
      ) {
        throw new ConflictException(
          'Organization slug already exists',
        );
      }

      safeDatabaseError(error);
    }
  }

  async findAll(
    userId: string,
  ) {
    try {
      return await this.database
        .withIdentity(
          userId,
          (tx) =>
            this.repository.findAll(tx),
        );
    } catch (error) {
      safeDatabaseError(error);
    }
  }

  async findById(
    userId: string,
    id: string,
  ) {
    uuidInput(id);

    try {
      return await this.database
        .withIdentity(
          userId,
          async (tx) => {
            const organization =
              await this.repository
                .findById(
                  tx,
                  id,
                );

            if (!organization) {
              throw new NotFoundException(
                'Organization not found',
              );
            }

            return organization;
          },
        );
    } catch (error) {
      safeDatabaseError(error);
    }
  }

  async update(
    userId: string,
    id: string,
    body: unknown,
  ) {
    uuidInput(id);

    const input =
      parseUpdateOrganization(body);

    try {
      return await this.database
        .withIdentityWrite(
          userId,
          async (tx) => {
            const organization =
              await this.repository
                .update(
                  tx,
                  id,
                  input,
                );

            if (!organization) {
              throw new NotFoundException(
                'Organization not found',
              );
            }

            return organization;
          },
        );
    } catch (error) {
      safeDatabaseError(error);
    }
  }
}

function postgresErrorCode(
  error: unknown,
): string | undefined {
  if (
    !error ||
    typeof error !== 'object'
  ) {
    return undefined;
  }

  const record =
    error as {
      code?: string;

      cause?: {
        code?: string;
      };
    };

  return (
    record.code ??
    record.cause?.code
  );
}