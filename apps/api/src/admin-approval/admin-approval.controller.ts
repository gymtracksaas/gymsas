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
import { CredentialGateInService } from '../auth/auth.module.js';
import { CredentialGateReadFilter } from '../auth/credential-gate-read.filter.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { AdminApprovalService } from './admin-approval.service.js';

@UseGuards(SupabaseJwtGuard)
@CredentialGateInService()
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
    return this.service.approve(user, id, body);
  }

  @Get(':id/provisioning')
  provisioning(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.getProvisioning(user, id);
  }

  @Post(':id/provisioning/retry')
  retry(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.retryProvisioning(user, id);
  }

  @Post(':id/credential/reissue')
  reissueCredential(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.service.reissueCredential(user, id);
  }
}
