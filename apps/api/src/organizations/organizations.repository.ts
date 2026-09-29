import { Injectable } from '@nestjs/common';

import { DatabaseService } from '../database/database.service.js';
import { organizations } from '../database/schema/organizations.schema.js';
import { CreateOrganizationDto } from '../dto/create-organization.dto.js';

@Injectable()
export class OrganizationsRepository {
  constructor(
    private readonly databaseService: DatabaseService,
  ) {}

  async findAll() {
    return this.databaseService.db
      .select()
      .from(organizations);
  }

  async create(data: CreateOrganizationDto) {
    const [organization] = await this.databaseService.db
      .insert(organizations)
      .values({
        name: data.name,
        slug: data.slug,
        phone: data.phone,
        email: data.email,
      })
      .returning();

    return organization;
  }
}
