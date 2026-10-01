import {
  Body,
  Controller,
  Get,
  Header,
  Param,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';

import type {
  AuthenticatedUser,
} from '../auth/auth-user.js';

import {
  CurrentUser,
} from '../auth/current-user.decorator.js';

import {
  SupabaseJwtGuard,
} from '../auth/supabase-jwt.guard.js';

import {
  OrganizationsService,
} from './organizations.service.js';

@Controller('organizations')
@UseGuards(SupabaseJwtGuard)
export class OrganizationsController {
  constructor(
    private readonly service:
      OrganizationsService,
  ) {}

  @Post()
  create(
    @CurrentUser()
    user: AuthenticatedUser,

    @Body()
    body: unknown,
  ) {
    return this.service.create(
      user.id,
      body,
    );
  }

  @Get()
  @Header(
    'Cache-Control',
    'private, no-store',
  )
  findAll(
    @CurrentUser()
    user: AuthenticatedUser,
  ) {
    return this.service.findAll(
      user.id,
    );
  }

  @Get(':organizationId')
  @Header(
    'Cache-Control',
    'private, no-store',
  )
  findById(
    @CurrentUser()
    user: AuthenticatedUser,

    @Param('organizationId')
    organizationId: string,
  ) {
    return this.service.findById(
      user.id,
      organizationId,
    );
  }

  @Patch(':organizationId')
  update(
    @CurrentUser()
    user: AuthenticatedUser,

    @Param('organizationId')
    organizationId: string,

    @Body()
    body: unknown,
  ) {
    return this.service.update(
      user.id,
      organizationId,
      body,
    );
  }
}