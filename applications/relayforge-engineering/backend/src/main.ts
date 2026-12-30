import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { loadLocalEnv } from './env';
import { createJsonLogger } from './observability/logger';
import { startTelemetry } from './observability/telemetry';

async function bootstrap(): Promise<void> {
  loadLocalEnv();
  const logger = createJsonLogger({ service: 'relayforge-engineering-backend' });
  Logger.overrideLogger(logger);
  const telemetry = startTelemetry({ defaultServiceName: 'relayforge-engineering-backend' });
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    rawBody: true,
    logger,
  });
  configureApp(app);
  if (telemetry) {
    logger.log('OpenTelemetry traces/metrics/logs export enabled (OTEL_ENABLED=true)', 'Bootstrap');
  }
  // Optional single-origin hosting of the built console (Phase 2, D-03). The
  // console uses hash routing, so no SPA rewrite middleware is required.
  const frontendDist = process.env.FRONTEND_DIST_DIR;
  if (frontendDist) {
    const resolved = resolve(process.cwd(), frontendDist);
    if (existsSync(resolve(resolved, 'index.html'))) {
      app.useStaticAssets(resolved);
      logger.log(`Serving console assets from ${resolved}`, 'Bootstrap');
    } else {
      logger.warn(`FRONTEND_DIST_DIR set but no index.html found at ${resolved}`, 'Bootstrap');
    }
  }
  const port = Number(process.env.PORT ?? 3000);
  await app.listen(port, '0.0.0.0');
  logger.log(`RelayForge backend listening on http://0.0.0.0:${port}/api/v1`, 'Bootstrap');
}

void bootstrap();
