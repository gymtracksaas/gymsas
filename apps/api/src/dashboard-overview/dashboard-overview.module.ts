import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { MembershipDeadlinesModule } from '../membership-deadlines/membership-deadlines.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { DashboardOverviewController } from './dashboard-overview.controller.js';
import { DashboardOverviewService } from './dashboard-overview.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule, MembershipDeadlinesModule, PaymentsModule],
  controllers: [DashboardOverviewController],
  providers: [DashboardOverviewService],
})
export class DashboardOverviewModule {}
