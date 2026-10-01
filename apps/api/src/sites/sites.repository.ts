import {
  Injectable,
} from '@nestjs/common';

import {
  and,
  eq,
} from 'drizzle-orm';

import type {
  DatabaseTransaction,
} from '../database/database.service.js';

import {
  sites,
} from '../database/schema/sites.schema.js';

import type {
  UpdateSiteDto,
} from './dto/update-site.dto.js';

@Injectable()
export class SitesRepository {
  async create(
    tx: DatabaseTransaction,
    input: {
      organizationId: string;
      name: string;
      timezone: string;
    },
  ) {
    const [row] = await tx
      .insert(sites)
      .values(input)
      .returning();

    return row;
  }

  findAllByOrganization(
    tx: DatabaseTransaction,
    organizationId: string,
  ) {
    return tx
      .select()
      .from(sites)
      .where(
        eq(
          sites.organizationId,
          organizationId,
        ),
      )
      .orderBy(sites.name);
  }

  async findById(
    tx: DatabaseTransaction,
    organizationId: string,
    siteId: string,
  ) {
    const [row] = await tx
      .select()
      .from(sites)
      .where(
        and(
          eq(
            sites.organizationId,
            organizationId,
          ),
          eq(
            sites.id,
            siteId,
          ),
        ),
      )
      .limit(1);

    return row;
  }

  async update(
    tx: DatabaseTransaction,
    organizationId: string,
    siteId: string,
    input: UpdateSiteDto,
  ) {
    const [row] = await tx
      .update(sites)
      .set({
        ...input,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(
            sites.organizationId,
            organizationId,
          ),
          eq(
            sites.id,
            siteId,
          ),
        ),
      )
      .returning();

    return row;
  }
}