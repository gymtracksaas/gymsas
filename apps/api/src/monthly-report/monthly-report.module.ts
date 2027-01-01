import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module.js';
import { ProfilePhotoStorageService } from '../profile-photos/profile-photo-storage.service.js';
import { MonthlyReportController } from './monthly-report.controller.js';
import { MonthlyReportService } from './monthly-report.service.js';

@Module({
  imports: [AuthModule],
  controllers: [MonthlyReportController],
  providers: [MonthlyReportService, ProfilePhotoStorageService],
})
export class MonthlyReportModule {}
