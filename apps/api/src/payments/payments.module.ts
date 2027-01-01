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
import { CashSessionController } from './cash-session.controller.js';
import { CashSessionService } from './cash-session.service.js';
import { CashCommandController } from './cash-command.controller.js';
import { CashCommandService } from './cash-command.service.js';

import { ReceiptSearchController } from './receipt-search.controller.js';
import { ReceiptSearchService } from './receipt-search.js';

@Module({
  // AuthorizationModule exports the rollout state the financial services
  // inject. Without it Nest cannot resolve the dependency and the API
  // refuses to start.
  imports: [DatabaseModule, AuthModule, AuthorizationModule],
  controllers: [MembershipPeriodsController, PaymentsController, CashCommandController, ReceiptSearchController, CashSessionController],
  providers: [FinancialReadService, FinancialWriteService, CashCommandService, ReceiptSearchService, CashSessionService],
  exports: [FinancialReadService],
})
export class PaymentsModule {}
