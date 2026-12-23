import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { observeFactoryOptions } from './observe.js';
import { applyDemoRequestBodySizeGuard } from './demo-requests/demo-requests.body-limit.js';
import { corsOriginsFrom, defaultApiPort, isCorsOriginAllowed } from './runtime-config.js';
import { createAppTelemetry } from './telemetry/telemetry.bootstrap.js';

async function bootstrap() {
  console.log(JSON.stringify({ event: 'gymtrack.api.runtime.versions', node: process.versions.node, tz: process.versions.tz }));
  const telemetry = await createAppTelemetry(process.env);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, observeFactoryOptions);
  app.disable('x-powered-by');
  if (telemetry?.middleware) app.use(telemetry.middleware);
  applyDemoRequestBodySizeGuard(app);
  let shuttingDown = false;
  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    const results = await Promise.allSettled([app.close()]);
    if (telemetry) await telemetry.shutdown().catch(() => undefined);
    if (results.some((result) => result.status === 'rejected')) process.exit(1);
    process.exit(0);
  };
  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
  const allowedOrigins = corsOriginsFrom(process.env.CORS_ALLOWED_ORIGINS);
  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (error: Error | null, allow?: boolean) => void,
    ) => callback(null, isCorsOriginAllowed(origin, allowedOrigins)),
    credentials: true,
  });
  const port = process.env.PORT ?? (process.env.VERCEL === '1' ? 3000 : defaultApiPort);
  await app.listen(port);
  telemetry?.markInstanceReady?.();
}
void bootstrap();
