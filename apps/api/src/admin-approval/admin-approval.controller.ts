import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CredentialGateExempt } from '../auth/auth.module.js';
import { CredentialGateReadFilter } from '../auth/credential-gate-read.filter.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { AdminApprovalService } from './admin-approval.service.js';
import { adminApplicationId, adminApproveBody } from './admin-approval.validation.js';

@UseGuards(SupabaseJwtGuard)
@CredentialGateExempt()
@UseFilters(CredentialGateReadFilter)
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
    return this.service.approve(user, adminApplicationId(id), decisionVersion);
  }

  @Get(':id/provisioning')
  provisioning(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.getProvisioning(user, adminApplicationId(id));
  }

  @Post(':id/provisioning/retry')
  retry(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.retryProvisioning(user, adminApplicationId(id));
  }

  @Post(':id/credential/reissue')
  reissueCredential(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.reissueCredential(user, adminApplicationId(id));
  }
}
