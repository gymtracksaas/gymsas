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

import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';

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
  PlatformAdminGuard,
} from '../metadata/platform-admin.guard.js';

import {
  CreateOrganizationRequest,
} from './dto/create-organization.dto.js';

import {
  UpdateOrganizationRequest,
} from './dto/update-organization.dto.js';

import {
  OrganizationsService,
} from './organizations.service.js';

@ApiTags('Organizations')
@ApiBearerAuth('access-token')
@Controller('organizations')
@UseGuards(SupabaseJwtGuard)
export class OrganizationsController {
  constructor(
    private readonly service:
      OrganizationsService,
  ) {}

  @Post()
  @UseGuards(PlatformAdminGuard)
  @ApiOperation({
    summary: 'Create an organization',
  })
  @ApiBody({
    type: CreateOrganizationRequest,
  })
  @ApiResponse({
    status: 201,
    description:
      'Organization created. Requires a platform admin token.',
  })
  @ApiResponse({
    status: 401,
    description:
      'Missing or invalid Supabase access token.',
  })
  @ApiResponse({
    status: 403,
    description:
      'Authenticated user is not a platform admin.',
  })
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
  @ApiOperation({
    summary:
      'List organizations visible to the current user',
  })
  @ApiResponse({
    status: 200,
    description:
      'Organizations visible through membership RLS.',
  })
  @ApiResponse({
    status: 401,
    description:
      'Missing or invalid Supabase access token.',
  })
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
  @ApiOperation({
    summary: 'Get one organization',
  })
  @ApiParam({
    name: 'organizationId',
    format: 'uuid',
    example:
      '00000000-0000-0000-0000-000000000000',
  })
  @ApiResponse({
    status: 200,
    description:
      'Organization visible through membership RLS.',
  })
  @ApiResponse({
    status: 401,
    description:
      'Missing or invalid Supabase access token.',
  })
  @ApiResponse({
    status: 404,
    description:
      'Organization not found.',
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
  ) {
    return this.service.findById(
      user.id,
      organizationId,
    );
  }

  @Patch(':organizationId')
  @UseGuards(PlatformAdminGuard)
  @ApiOperation({
    summary: 'Update an organization',
  })
  @ApiParam({
    name: 'organizationId',
    format: 'uuid',
    example:
      '00000000-0000-0000-0000-000000000000',
  })
  @ApiBody({
    type: UpdateOrganizationRequest,
  })
  @ApiResponse({
    status: 200,
    description:
      'Organization updated. Requires a platform admin token.',
  })
  @ApiResponse({
    status: 401,
    description:
      'Missing or invalid Supabase access token.',
  })
  @ApiResponse({
    status: 403,
    description:
      'Authenticated user is not a platform admin.',
  })
  @ApiResponse({
    status: 404,
    description:
      'Organization not found.',
  })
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