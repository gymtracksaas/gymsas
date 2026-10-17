import { Module } from '@nestjs/common';
import { DatabaseModule } from '../database/database.module.js';
import { AuthModule } from '../auth/auth.module.js';
import {
  MembershipPeriodsController,
  PaymentsController,
} from './financial.controller.js';
import { FinancialReadService } from './financial-read.service.js';
import { FinancialWriteService } from './financial-write.service.js';

@Module({
  imports: [DatabaseModule, AuthModule],
  controllers: [MembershipPeriodsController, PaymentsController],
  providers: [FinancialReadService, FinancialWriteService],
})
export class PaymentsModule {}
