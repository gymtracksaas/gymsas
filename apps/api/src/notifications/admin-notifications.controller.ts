import {
  BadRequestException, Body, Controller, Get, Header, HttpCode, NotFoundException, Param, Post, UseFilters, UseGuards,
} from '@nestjs/common';
import { CredentialGateInService } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadFilter } from '../auth/credential-gate-read.filter.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { SupabaseJwtGuard } from '../auth/supabase-jwt.guard.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { PlatformAdminDenied, PlatformAdminService } from '../platform-admin/platform-admin.service.js';
import {
  platformNotificationPage, readPlatformNotification, readPlatformNotificationsUntil, shownUntil,
} from './notification-items.js';

function valid<T>(read: () => T): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof CustomerDomainError) throw new BadRequestException('Invalid notification request');
    throw error;
  }
}

@UseGuards(SupabaseJwtGuard)
@CredentialGateInService()
@UseFilters(CredentialGateReadFilter)
@Controller('v1/admin/notifications')
export class AdminNotificationsController {
  constructor(
    private readonly gate: CredentialGateService,
    private readonly platformAdmins: PlatformAdminService,
  ) {}

  @Get()
  @Header('Cache-Control', 'private, no-store')
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.gate.withAllowedIdentityRead(user, async (tx) => {
      await this.requireAdmin(tx, user);
      return platformNotificationPage(tx, user.id);
    });
  }

  @Post('read-all')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  markAllRead(@CurrentUser() user: AuthenticatedUser, @Body() raw: unknown) {
    return this.gate.withAllowedIdentityWrite(user, async (tx) => {
      await this.requireAdmin(tx, user);
      const until = valid(() => shownUntil(bodyRecord(raw, ['until']).until));
      await readPlatformNotificationsUntil(tx, user.id, until);
      return { until };
    });
  }

  @Post(':id/read')
  @HttpCode(200)
  @Header('Cache-Control', 'private, no-store')
  markRead(@CurrentUser() user: AuthenticatedUser, @Param('id') rawId: string) {
    return this.gate.withAllowedIdentityWrite(user, async (tx) => {
      await this.requireAdmin(tx, user);
      const opened = await readPlatformNotification(tx, user.id, valid(() => uuid(rawId)));
      if (!opened) throw new NotFoundException('Notification not found');
      return opened;
    });
  }

  private async requireAdmin(tx: DatabaseTransaction, user: AuthenticatedUser) {
    if (!(await this.platformAdmins.isEligible(tx, user.id))) {
      throw new PlatformAdminDenied('Platform Admin access required');
    }
  }
}
