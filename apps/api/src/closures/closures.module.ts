import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { ClosuresController } from './closures.controller.js';
import { ClosuresService } from './closures.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [ClosuresController],
  providers: [ClosuresService],
})
export class ClosuresModule {}
