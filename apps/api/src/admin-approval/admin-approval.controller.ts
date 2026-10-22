import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { PlatformAdminGuard } from '../platform-admin/platform-admin.guard.js';
import { AdminApprovalService } from './admin-approval.service.js';
import { adminApplicationId, adminApproveBody } from './admin-approval.validation.js';

/**
 * The approval commands of one Book a Demo application (GYM-78).
 *
 * The routes extend the existing unversioned `/admin/applications` family: no
 * existing route moves or is renamed, and there is no second application
 * surface. The guard stack is the one the review routes already use, so an
 * unauthenticated caller is a 401 and a caller without current Platform Admin
 * eligibility is a 403 before any application is read.
 *
 * The approve route records the decision and provisions the gym: exactly one
 * organization, exactly one protected Owner and zero sites. The provisioning
 * read never calls the provider, and the retry route is an explicit Admin
 * recovery command that resumes the same operation.
 */
@UseGuards(SupabaseJwtGuard, PlatformAdminGuard)
@Controller('admin/applications')
export class AdminApprovalController {
  constructor(private readonly service: AdminApprovalService) {}

  @Post(':id/approve')
  approve(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: unknown,
  ) {
    const { decisionVersion } = adminApproveBody(body);
    return this.service.approve(user.id, adminApplicationId(id), decisionVersion);
  }

  @Get(':id/provisioning')
  provisioning(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.getProvisioning(user.id, adminApplicationId(id));
  }

  @Post(':id/provisioning/retry')
  retry(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.retryProvisioning(user.id, adminApplicationId(id));
  }

  /**
   * Rotate the initial credential (GYM-79).
   *
   * Admin-only and explicit. It is the approved recovery for a lost credential
   * before the first change and for an expired gate; there is no self-service
   * resend.
   */
  @Post(':id/credential/reissue')
  reissueCredential(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.reissueCredential(user.id, adminApplicationId(id));
  }
}
