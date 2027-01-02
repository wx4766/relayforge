import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { createJsonLogger, startTelemetry } from '@relayforge/ack-server';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { loadHostEnv } from './env';

const SERVICE_NAME = 'ack-host-minimal';

async function bootstrap(): Promise<void> {
  loadHostEnv();
  if (!process.env.ACK_SERVICE_NAME?.trim()) process.env.ACK_SERVICE_NAME = SERVICE_NAME;
  const logger = createJsonLogger({ service: SERVICE_NAME });
  Logger.overrideLogger(logger);
  const telemetry = startTelemetry({ defaultServiceName: SERVICE_NAME });
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    logger,
  });
  configureApp(app);
  if (telemetry) {
    logger.log('OpenTelemetry export enabled (OTEL_ENABLED=true)', 'Bootstrap');
  }
  // Optional single-origin hosting of a built frontend (hash routing assumed).
  const frontendDist = process.env.FRONTEND_DIST_DIR;
  if (frontendDist) {
    const resolved = resolve(process.cwd(), frontendDist);
    if (existsSync(resolve(resolved, 'index.html'))) {
      app.useStaticAssets(resolved);
      logger.log(`Serving static assets from ${resolved}`, 'Bootstrap');
    } else {
      logger.warn(`FRONTEND_DIST_DIR set but no index.html found at ${resolved}`, 'Bootstrap');
    }
  }
  const port = Number(process.env.PORT ?? 3100);
  await app.listen(port, '0.0.0.0');
  logger.log(`ACK host minimal listening on http://0.0.0.0:${port}/api/v1`, 'Bootstrap');
}

void bootstrap();
