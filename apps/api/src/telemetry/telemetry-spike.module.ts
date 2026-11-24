import { Controller, Get, Module } from '@nestjs/common';

import { readTelemetrySettings } from './telemetry.config.js';

@Controller('telemetry-spike')
class TelemetrySpikeController {
  @Get('failure')
  failure(): never {
    throw new Error(
      'Synthetic OBS-101 failure. Canary values in this message must never be exported.',
    );
  }
}

@Module({ controllers: [TelemetrySpikeController] })
export class TelemetrySpikeModule {}

export const telemetrySpikeImports = readTelemetrySettings(process.env).enabled
  ? [TelemetrySpikeModule]
  : [];
