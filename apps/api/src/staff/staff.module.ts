import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { StaffController } from './staff.controller.js';
import { StaffReadService } from './staff-read.service.js';
import { StaffWriteService } from './staff-write.service.js';

@Module({
  imports: [AuthModule],
  controllers: [StaffController],
  providers: [StaffReadService, StaffWriteService],
})
export class StaffModule {}
