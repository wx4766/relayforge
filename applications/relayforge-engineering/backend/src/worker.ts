import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadLocalEnv } from './env';
import { DeliveryService } from './delivery/delivery.service';
import { DecisionsService } from './work/decisions.service';
import { ExecutionsService } from './work/executions.service';
import { RateLimitService } from './common/rate-limit.service';
import { ArtifactsService } from './artifacts/artifacts.service';
import { createJsonLogger } from './observability/logger';
import { shutdownTelemetry, startTelemetry } from './observability/telemetry';

/**
 * Outbox Dispatcher / delivery worker (M3-01 / M3-02 / M3-04, ADR-0004/0005).
 * Reuses the same Nest application context and database as the API process, so
 * it honours the same module boundaries and can run as a separate container.
 */
async function bootstrap(): Promise<void> {
  loadLocalEnv();
  const loggerService = createJsonLogger({ service: 'relayforge-engineering-worker' });
  Logger.overrideLogger(loggerService);
  const logger = new Logger('Worker');
  startTelemetry({ defaultServiceName: 'relayforge-engineering-worker' });
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: loggerService,
  });
  const delivery = app.get(DeliveryService);
  const executions = app.get(ExecutionsService);
  const decisions = app.get(DecisionsService);
  const rateLimit = app.get(RateLimitService);
  const artifacts = app.get(ArtifactsService);
  const pollIntervalMs = Math.max(100, Number(process.env.WORKER_POLL_INTERVAL_MS ?? 1000) || 1000);
  const workerId = process.env.WORKER_ID ?? `worker-${process.pid}`;
  let stopping = false;
  const stop = () => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  logger.log(`Delivery worker started (id=${workerId}, interval=${pollIntervalMs}ms)`);
  try {
    while (!stopping) {
      try {
        const summary = await delivery.runOnce({ workerId });
        const leasesExpired = await executions.expireDueLeases();
        const decisionsExpired = await decisions.expireDueDecisions();
        await rateLimit.sweepExpired();
        const uploadsExpired = await artifacts.sweepStalePendingUploads();
        if (
          summary.eventsProcessed > 0 ||
          summary.eventsFailed > 0 ||
          summary.deliveriesProcessed > 0 ||
          summary.deliveriesFailed > 0 ||
          leasesExpired > 0 ||
          decisionsExpired > 0 ||
          uploadsExpired > 0
        ) {
          logger.log(
            `dispatch events=${summary.eventsProcessed}/${summary.eventsClaimed} deliveries=${summary.deliveriesProcessed} failed=${summary.eventsFailed}/${summary.deliveriesFailed} leasesExpired=${leasesExpired} decisionsExpired=${decisionsExpired} uploadsExpired=${uploadsExpired}`,
          );
        }
      } catch (error) {
        logger.error('Dispatch cycle failed', error instanceof Error ? error.stack : String(error));
      }
      if (stopping) break;
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  } finally {
    await app.close();
    await shutdownTelemetry();
    logger.log('Delivery worker stopped');
  }
}

void bootstrap();
