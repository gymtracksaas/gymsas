import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { corsOriginsFrom, defaultApiPort, isCorsOriginAllowed } from './runtime-config.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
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
