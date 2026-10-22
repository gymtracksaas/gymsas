import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { OwnerOnboardingController } from './owner-onboarding.controller.js';
import { OwnerOnboardingService } from './owner-onboarding.service.js';

@Module({
  imports: [AuthModule],
  controllers: [OwnerOnboardingController],
  providers: [OwnerOnboardingService],
})
export class OwnerOnboardingModule {}
