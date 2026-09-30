import { Module } from '@nestjs/common';

import { MeController } from './me.controller.js';
import { MeService } from './me.service.js';

/**
 * Serves GET /v1/me/context.
 *
 * NOTE: intentionally NOT imported by AppModule in this branch — module
 * wiring is owned by Agent 6 (integration) to avoid cross-agent conflicts.
 */
@Module({
  controllers: [MeController],
  providers: [MeService],
  exports: [MeService],
})
export class MeModule {}
