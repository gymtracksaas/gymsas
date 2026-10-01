import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { PlatformAdminGuard } from '../metadata/platform-admin.guard.js';
import { OrganizationsRepository } from '../organizations/organizations.repository.js';
import { SitesController } from './sites.controller.js';
import { SitesRepository } from './sites.repository.js';
import { SitesService } from './sites.service.js';

@Module({
  imports: [AuthModule],
  controllers: [SitesController],
  providers: [OrganizationsRepository, SitesRepository, SitesService, PlatformAdminGuard],
})
export class SitesModule {}
