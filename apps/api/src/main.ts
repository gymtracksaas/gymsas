import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module.js';
import { observeFactoryOptions } from './observe.js';
import { applyDemoRequestBodySizeGuard } from './demo-requests/demo-requests.body-limit.js';
import { corsOriginsFrom, defaultApiPort, isCorsOriginAllowed } from './runtime-config.js';
import { createAppTelemetry } from './telemetry/telemetry.bootstrap.js';

async function bootstrap() {
  const telemetry = await createAppTelemetry(process.env);
  const app = await NestFactory.create<NestExpressApplication>(AppModule, observeFactoryOptions);
  if (telemetry?.middleware) app.use(telemetry.middleware);
  // Registered before listen()/init() installs the JSON parser, so the public
  // route's size bound applies before Nest buffers an unverifiable body.
  applyDemoRequestBodySizeGuard(app);
  app.enableShutdownHooks();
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
}
void bootstrap();
