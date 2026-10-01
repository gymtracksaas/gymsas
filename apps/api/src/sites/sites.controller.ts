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
  SitesService,
} from './sites.service.js';

@Controller(
  'organizations/:organizationId/sites',
)
@UseGuards(SupabaseJwtGuard)
export class SitesController {
  constructor(
    private readonly service:
      SitesService,
  ) {}

  @Post()
  create(
    @CurrentUser()
    user: AuthenticatedUser,

    @Param('organizationId')
    organizationId: string,

    @Body()
    body: unknown,
  ) {
    return this.service.create(
      user.id,
      organizationId,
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

    @Param('organizationId')
    organizationId: string,
  ) {
    return this.service.findAll(
      user.id,
      organizationId,
    );
  }

  @Get(':siteId')
  @Header(
    'Cache-Control',
    'private, no-store',
  )
  findById(
    @CurrentUser()
    user: AuthenticatedUser,

    @Param('organizationId')
    organizationId: string,

    @Param('siteId')
    siteId: string,
  ) {
    return this.service.findById(
      user.id,
      organizationId,
      siteId,
    );
  }

  @Patch(':siteId')
  update(
    @CurrentUser()
    user: AuthenticatedUser,

    @Param('organizationId')
    organizationId: string,

    @Param('siteId')
    siteId: string,

    @Body()
    body: unknown,
  ) {
    return this.service.update(
      user.id,
      organizationId,
      siteId,
      body,
    );
  }
}