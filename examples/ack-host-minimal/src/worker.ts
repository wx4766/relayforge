import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import {
  ArtifactsService,
  createJsonLogger,
  DecisionsService,
  DeliveryService,
  ExecutionsService,
  RateLimitService,
  shutdownTelemetry,
  startTelemetry,
} from '@relayforge/ack-server';
import { AppModule } from './app.module';
import { loadHostEnv } from './env';

const SERVICE_NAME = 'ack-host-minimal-worker';

/**
 * Generic ACK worker loop: drains outbox/deliveries and expires leases,
 * decisions, rate-limit buckets and stale artifact uploads. Uses the same
 * application context and database as the API process (share nothing in memory).
 */
async function bootstrap(): Promise<void> {
  loadHostEnv();
  if (!process.env.ACK_SERVICE_NAME?.trim()) process.env.ACK_SERVICE_NAME = SERVICE_NAME;
  const loggerService = createJsonLogger({ service: SERVICE_NAME });
  Logger.overrideLogger(loggerService);
  const logger = new Logger('Worker');
  startTelemetry({ defaultServiceName: SERVICE_NAME });
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: loggerService,
  });
  const delivery = app.get(DeliveryService);
  const executions = app.get(ExecutionsService);
  const decisions = app.get(DecisionsService);
  const rateLimit = app.get(RateLimitService);
  const artifacts = app.get(ArtifactsService);
  const pollIntervalMs = Math.max(100, Number(process.env.WORKER_POLL_INTERVAL_MS ?? 1000) || 1000);
  const workerId = process.env.WORKER_ID ?? `host-worker-${process.pid}`;
  let stopping = false;
  const stop = (): void => {
    stopping = true;
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  logger.log(`ACK host minimal worker started (id=${workerId}, interval=${pollIntervalMs}ms)`);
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
    logger.log('ACK host minimal worker stopped');
  }
}

void bootstrap();
