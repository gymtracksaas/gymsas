import { createObserveModule } from '@nestjs/observe';
import { observeQueryRedaction, readObserveSettings } from './observe.config.js';

// One matched module/instrument pair for the entire Nest application.
const { ObserveModule, ObserveInstrument } = createObserveModule({
  sourceContext: false,
  attachTraceIdToLogs: false,
});

const settings = readObserveSettings(process.env);

// No dynamic module, worker, exporter, credentials or instrumentation hook when off.
export const observeImports = settings.enabled
  ? [
      ObserveModule.forRoot({
        appKey: settings.appKey,
        appSecret: settings.appSecret,
        serviceId: 'gymtrack-api',
        serviceVersion: settings.serviceVersion,
        http: {
          ignore: ['/health', '/health/database'],
          capture: false,
          queryParamsObfuscateRegex: observeQueryRedaction,
        },
        tracesSampleRate: 0.1,
        runtimeMetrics: false,
        outgoing: false,
        forwardLogs: false,
      }),
    ]
  : [];

export const observeFactoryOptions = settings.enabled
  ? { instrument: ObserveInstrument }
  : {};
