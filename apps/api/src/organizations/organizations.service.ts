import { Injectable } from '@nestjs/common';

import { CreateOrganizationDto } from '../dto/create-organization.dto.js';
import { OrganizationsRepository } from './organizations.repository.js';

@Injectable()
export class OrganizationsService {
  constructor(
    private readonly organizationsRepository: OrganizationsRepository,
  ) {}

  findAll() {
    return this.organizationsRepository.findAll();
  }

  create(data: CreateOrganizationDto) {
    return this.organizationsRepository.create(data);
  }
}
