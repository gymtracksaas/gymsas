import { NestFactory } from '@nestjs/core';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';

import { AppModule } from './app.module.js';
import {
  corsOriginsFrom,
  defaultApiPort,
  isCorsOriginAllowed,
} from './runtime-config.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule);

  app.enableShutdownHooks();

  const allowedOrigins = corsOriginsFrom(
    process.env.CORS_ALLOWED_ORIGINS,
  );

  app.enableCors({
    origin: (
      origin: string | undefined,
      callback: (
        error: Error | null,
        allow?: boolean,
      ) => void,
    ) =>
      callback(
        null,
        isCorsOriginAllowed(
          origin,
          allowedOrigins,
        ),
      ),
    credentials: true,
  });

  const swaggerConfig = new DocumentBuilder()
  .setTitle('Gymtrack API')
  .setDescription('Gymtrack backend API documentation')
  .setVersion('1.0')
  .addBearerAuth(
    {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    },
    'access-token',
  )
  .build();
  const swaggerDocument =
    SwaggerModule.createDocument(
      app,
      swaggerConfig,
    );

  SwaggerModule.setup(
    'docs',
    app,
    swaggerDocument,
  );

  const port =
    process.env.PORT ??
    (process.env.VERCEL === '1'
      ? 3000
      : defaultApiPort);

  await app.listen(port);
}
void bootstrap();