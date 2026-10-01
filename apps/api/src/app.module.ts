import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './auth/auth.module.js';
import { MeModule } from './me/me.module.js';
import { OrganizationsModule } from './organizations/organizations.module.js';
import { SitesModule } from './sites/sites.module.js';

// NOTE: AuthModule (Agent 2) and MeModule (Agent 4) are provided via the
// feat/auth-role-dashboard-wave1 integration branch. This wiring assumes
// those modules are merged before/with this contract commit; tsc passes
// only post-integration, not standalone in this branch.

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),
    DatabaseModule,
    AuthModule,
    MeModule,
    OrganizationsModule,
    SitesModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
