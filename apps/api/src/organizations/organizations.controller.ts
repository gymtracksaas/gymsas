import {
  Body,
  Controller,
  Get,
  Post,
} from '@nestjs/common';

import { CreateOrganizationDto } from '../dto/create-organization.dto.js';
import { OrganizationsService } from './organizations.service.js';

@Controller('organizations')
export class OrganizationsController {
  constructor(
    private readonly organizationsService: OrganizationsService,
  ) {}

  @Get()
  findAll() {
    return this.organizationsService.findAll();
  }

  @Post()
  create(
    @Body() createOrganizationDto: CreateOrganizationDto,
  ) {
    return this.organizationsService.create(
      createOrganizationDto,
    );
  }
}
