import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module.js';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { MessageTextsController } from './message-texts.controller.js';
import { MessageTextsService } from './message-texts.service.js';

@Module({
  imports: [AuthModule, AuthorizationModule],
  controllers: [MessageTextsController],
  providers: [MessageTextsService],
})
export class MessageTextsModule {}
