import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { SitesController } from './sites.controller.js';
import { SitesService } from './sites.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [SitesController],
  providers: [SitesService],
})
export class SitesModule {}
