import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { DatabaseModule } from './database/database.module.js';
import { AuthModule } from './auth/auth.module.js';
import { MeModule } from './me/me.module.js';
import { AdminProvisioningModule } from './admin-provisioning/admin-provisioning.module.js';
import { AdminLifecycleModule } from './admin-lifecycle/admin-lifecycle.module.js';
import { OwnerInvitationsModule } from './owner-invitations/owner-invitations.module.js';
import { MembersModule } from './members/members.module.js';
import { MembershipPlansModule } from './membership-plans/membership-plans.module.js';
import { MembershipsModule } from './memberships/memberships.module.js';
import { PaymentsModule } from './payments/payments.module.js';
import { StaffModule } from './staff/staff.module.js';
@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    DatabaseModule,
    AuthModule,
    MeModule,
    AdminProvisioningModule,
    AdminLifecycleModule,
    OwnerInvitationsModule,
    MembersModule,
    MembershipPlansModule,
    MembershipsModule,
    PaymentsModule,
    StaffModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule {}
