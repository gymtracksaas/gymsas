import {
  Injectable,
} from '@nestjs/common';

import {
  eq,
} from 'drizzle-orm';

import type {
  DatabaseTransaction,
} from '../database/database.service.js';

import {
  organizations,
} from '../database/schema/organizations.schema.js';

import type {
  CreateOrganizationDto,
} from './dto/create-organization.dto.js';

import type {
  UpdateOrganizationDto,
} from './dto/update-organization.dto.js';

@Injectable()
export class OrganizationsRepository {
  async create(
    tx: DatabaseTransaction,
    input: CreateOrganizationDto,
  ) {
    const [row] = await tx
      .insert(organizations)
      .values(input)
      .returning();

    return row;
  }

  findAll(
    tx: DatabaseTransaction,
  ) {
    return tx
      .select()
      .from(organizations)
      .orderBy(organizations.name);
  }

  async findById(
    tx: DatabaseTransaction,
    id: string,
  ) {
    const [row] = await tx
      .select()
      .from(organizations)
      .where(
        eq(
          organizations.id,
          id,
        ),
      )
      .limit(1);

    return row;
  }

  async slugExists(
    tx: DatabaseTransaction,
    slug: string,
  ): Promise<boolean> {
    const [row] = await tx
      .select({
        id: organizations.id,
      })
      .from(organizations)
      .where(
        eq(
          organizations.slug,
          slug,
        ),
      )
      .limit(1);

    return Boolean(row);
  }

  async update(
    tx: DatabaseTransaction,
    id: string,
    input: UpdateOrganizationDto,
  ) {
    const [row] = await tx
      .update(organizations)
      .set({
        ...input,
        updatedAt: new Date(),
      })
      .where(
        eq(
          organizations.id,
          id,
        ),
      )
      .returning();

    return row;
  }
}