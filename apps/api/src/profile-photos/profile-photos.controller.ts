import { Controller, Delete, Get, Headers, HttpCode, Param, Put, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { ProfilePhotosService, type ProfilePhotoRead } from './profile-photos.service.js';

function photoResponse(photo: ProfilePhotoRead, response: Response): StreamableFile | undefined {
  response.setHeader('Cache-Control', 'private, no-cache');
  response.setHeader('ETag', `"${photo.version}"`);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (photo.bytes) return new StreamableFile(photo.bytes, { type: 'image/webp', length: photo.bytes.length });
  response.status(304);
  return undefined;
}

@CustomerDomainHttp()
@Controller('profile-photos')
export class ProfilePhotosController {
  constructor(private readonly photos: ProfilePhotosService) {}

  @Get('members/:memberId')
  @CredentialGateInService()
  async readMember(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationId: unknown,
    @Param('memberId') memberId: unknown, @Headers('if-none-match') cached: unknown, @Res({ passthrough: true }) response: Response) {
    return photoResponse(await this.photos.readMember(user, organizationId, memberId, cached), response);
  }

  @Put('members/:memberId')
  @CredentialGateInTransaction()
  async writeMember(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationId: unknown,
    @Param('memberId') memberId: unknown, @Req() request: Request) {
    return this.photos.writeMember(user, organizationId, memberId, request);
  }

  @Delete('members/:memberId')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async removeMember(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationId: unknown,
    @Param('memberId') memberId: unknown) {
    await this.photos.removeMember(user, organizationId, memberId);
  }

  @Get('staff/:staffMembershipId')
  @CredentialGateInService()
  async readStaff(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationId: unknown,
    @Param('staffMembershipId') staffId: unknown, @Headers('if-none-match') cached: unknown, @Res({ passthrough: true }) response: Response) {
    return photoResponse(await this.photos.readStaff(user, organizationId, staffId, cached), response);
  }

  @Get('me')
  @CredentialGateInService()
  async readOwn(@CurrentUser() user: AuthenticatedUser, @Headers('if-none-match') cached: unknown,
    @Res({ passthrough: true }) response: Response) {
    return photoResponse(await this.photos.readOwn(user, cached), response);
  }

  @Put('me')
  @CredentialGateInTransaction()
  async writeOwn(@CurrentUser() user: AuthenticatedUser, @Req() request: Request) {
    return this.photos.writeOwn(user, request);
  }

  @Delete('me')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async removeOwn(@CurrentUser() user: AuthenticatedUser) {
    await this.photos.removeOwn(user);
  }

  @Get('organization')
  @CredentialGateInService()
  async readOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Headers('if-none-match') cached: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    return photoResponse(await this.photos.readOrganization(user, organizationId, cached), response);
  }

  @Put('organization')
  @CredentialGateInTransaction()
  async writeOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
    @Req() request: Request,
  ) {
    return this.photos.writeOrganization(user, organizationId, request);
  }

  @Delete('organization')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async removeOrganization(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationId: unknown,
  ) {
    await this.photos.removeOrganization(user, organizationId);
  }
}
