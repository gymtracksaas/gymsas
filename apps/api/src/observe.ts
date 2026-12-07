import {
  observeHealthIgnore,
  observeQueryRedaction,
  readObserveSettings,
} from './observe.config.js';

const settings = readObserveSettings(process.env);

// Construct the SDK only when opted in. createObserveModule() patches global
// fetch, so even invoking it without registering forRoot() changes the API
// when Observe is supposedly off.
const observe = settings.enabled ? await import('@nestjs/observe') : undefined;
const sdk = observe && settings.enabled
  ? observe.createObserveModule({
      sourceContext: false,
      attachTraceIdToLogs: false,
    })
  : undefined;

// Exactly one matched module/instrument pair for an enabled Nest application.
export const observeImports = sdk && settings.enabled
  ? [
      sdk.ObserveModule.forRoot({
        appKey: settings.appKey,
        appSecret: settings.appSecret,
        serviceId: 'gymtrack-api',
        serviceVersion: settings.serviceVersion,
        http: {
          ignore: [observeHealthIgnore],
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

export const observeFactoryOptions = sdk
  ? { instrument: sdk.ObserveInstrument }
  : {};
