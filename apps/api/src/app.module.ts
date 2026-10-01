import {
  Module,
} from '@nestjs/common';

import {
  ConfigModule,
} from '@nestjs/config';

import {
  AppController,
} from './app.controller.js';

import {
  AppService,
} from './app.service.js';

import {
  AuthModule,
} from './auth/auth.module.js';

import {
  DatabaseModule,
} from './database/database.module.js';

import {
  MeModule,
} from './me/me.module.js';

import {
  OrganizationsModule,
} from './organizations/organizations.module.js';

import {
  SitesModule,
} from './sites/sites.module.js';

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

  controllers: [
    AppController,
  ],

  providers: [
    AppService,
  ],
})
export class AppModule {}