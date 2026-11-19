import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from './financial.controller.js';
import { FinancialReadService } from './financial-read.service.js';
import { FinancialWriteService } from './financial-write.service.js';

@Module({
  // AuthorizationModule exports the rollout state the financial services
  // inject. Without it Nest cannot resolve the dependency and the API
  // refuses to start.
  imports: [DatabaseModule, AuthModule, AuthorizationModule],
  controllers: [MembershipPeriodsController, PaymentsController],
  providers: [FinancialReadService, FinancialWriteService],
})
export class PaymentsModule {}
