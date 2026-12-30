import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { OffersController } from './offers.controller.js';
import { OffersService } from './offers.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [OffersController],
  providers: [OffersService],
})
export class OffersModule {}
