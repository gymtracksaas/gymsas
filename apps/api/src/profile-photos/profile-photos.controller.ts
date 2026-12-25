import { Controller, Delete, Get, Headers, HttpCode, Param, Put, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CredentialGateExempt, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { ProfilePhotosService } from './profile-photos.service.js';
import type { ProfilePhotoType } from './photo-file.js';

function photoResponse(photo: { bytes: Buffer; type: ProfilePhotoType }, response: Response): StreamableFile {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  return new StreamableFile(photo.bytes, { type: photo.type });
}

@CustomerDomainHttp()
@Controller('profile-photos')
export class ProfilePhotosController {
  constructor(private readonly photos: ProfilePhotosService) {}

  @Get('members/:memberId')
  @CredentialGateExempt()
  async readMember(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationId: unknown,
    @Param('memberId') memberId: unknown, @Res({ passthrough: true }) response: Response) {
    return photoResponse(await this.photos.readMember(user, organizationId, memberId), response);
  }

  @Put('members/:memberId')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async writeMember(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationId: unknown,
    @Param('memberId') memberId: unknown, @Req() request: Request) {
    await this.photos.writeMember(user, organizationId, memberId, request);
  }

  @Delete('members/:memberId')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async removeMember(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationId: unknown,
    @Param('memberId') memberId: unknown) {
    await this.photos.removeMember(user, organizationId, memberId);
  }

  @Get('staff/:staffMembershipId')
  @CredentialGateExempt()
  async readStaff(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationId: unknown,
    @Param('staffMembershipId') staffId: unknown, @Res({ passthrough: true }) response: Response) {
    return photoResponse(await this.photos.readStaff(user, organizationId, staffId), response);
  }

  @Get('me')
  @CredentialGateExempt()
  async readOwn(@CurrentUser() user: AuthenticatedUser, @Res({ passthrough: true }) response: Response) {
    return photoResponse(await this.photos.readOwn(user), response);
  }

  @Put('me')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async writeOwn(@CurrentUser() user: AuthenticatedUser, @Req() request: Request) {
    await this.photos.writeOwn(user, request);
  }

  @Delete('me')
  @CredentialGateInTransaction()
  @HttpCode(204)
  async removeOwn(@CurrentUser() user: AuthenticatedUser) {
    await this.photos.removeOwn(user);
  }
}
