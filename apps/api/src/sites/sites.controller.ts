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

import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

import {
  CreateSiteRequest,
} from './dto/create-site.dto.js';

import {
  UpdateSiteRequest,
} from './dto/update-site.dto.js';

@ApiTags('Organizations')
@ApiBearerAuth('access-token')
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
  @ApiOperation({
    summary: 'Create a site in an organization',
  })
  @ApiParam({
    name: 'organizationId',
    example: '00000000-0000-0000-0000-000000000000',
  })
  @ApiBody({
    type: CreateSiteRequest,
  })
  @ApiResponse({
    status: 201,
    description:
      'Site created. Requires a platform admin token.',
  })
  @ApiResponse({
    status: 403,
    description: 'Authenticated user is not a platform admin.',
  })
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
  @ApiOperation({
    summary: 'List sites visible in an organization',
  })
  @ApiParam({
    name: 'organizationId',
    example: '00000000-0000-0000-0000-000000000000',
  })
  @ApiResponse({
    status: 200,
    description:
      'Sites visible through membership RLS.',
  })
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
  @ApiOperation({
    summary: 'Get one site',
  })
  @ApiParam({
    name: 'organizationId',
    example: '00000000-0000-0000-0000-000000000000',
  })
  @ApiParam({
    name: 'siteId',
    example: '00000000-0000-0000-0000-000000000000',
  })
  @ApiResponse({
    status: 200,
    description:
      'Site visible through membership RLS.',
  })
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
  @ApiOperation({
    summary: 'Update a site',
  })
  @ApiParam({
    name: 'organizationId',
    example: '00000000-0000-0000-0000-000000000000',
  })
  @ApiParam({
    name: 'siteId',
    example: '00000000-0000-0000-0000-000000000000',
  })
  @ApiBody({
    type: UpdateSiteRequest,
  })
  @ApiResponse({
    status: 200,
    description:
      'Site updated. Requires a platform admin token.',
  })
  @ApiResponse({
    status: 403,
    description: 'Authenticated user is not a platform admin.',
  })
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
